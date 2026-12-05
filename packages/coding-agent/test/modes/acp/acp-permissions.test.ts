// Extensions audit, finding 20 (B-11): in ACP mode a confirmation goes to the client as session/request_permission on the
// running tool call and only an explicit allow passes; an edit reports diff content; credential errors are
// auth_required. In process, faux provider, stdio replaced by a stream.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../../../src/core/agent-session/agent-session-runtime.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { acpUiContext, permissionAllowed, permissionParams } from "../../../src/modes/acp/acp-permissions.ts";
import { editDiffs, isAuthError, replayUpdates } from "../../../src/modes/acp/acp-protocol.ts";
import { createHarness } from "../../suite/harness.ts";

const io = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("../../../src/core/lifecycle/output-guard.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	writeRawStdout: (text: string) => io.lines.push(...text.split("\n").filter(Boolean)),
}));

const { runAcpMode } = await import("../../../src/modes/acp/acp-mode.ts");

afterEach(() => {
	io.lines = [];
});

// What the tests read of an agent message on stdout; the wire is untyped JSON.
interface AcpMessage {
	id?: number | string | null;
	method?: string;
	params?: { update?: Record<string, unknown> & { sessionUpdate?: string }; [field: string]: unknown };
	result?: {
		sessionId?: string;
		modes?: { currentModeId?: string; availableModes: Array<{ id: string }> };
	};
	error?: { code: number };
}

const messages = () => io.lines.map((line) => JSON.parse(line) as AcpMessage);
const updatesOf = (all: AcpMessage[]) =>
	all.flatMap((m) => (m.method === "session/update" && m.params?.update ? [m.params.update] : []));

describe("permission helpers", () => {
	it("names the newest running call of the asked tool and reads only an explicit allow", () => {
		const open = [
			{ toolCallId: "a", toolName: "bash" },
			{ toolCallId: "b", toolName: "write" },
		];
		const params = permissionParams("s1", open, "Allow bash?", "rm -r build");
		expect(params).toMatchObject({
			sessionId: "s1",
			toolCall: { toolCallId: "a", title: "Allow bash?" },
			options: [{ kind: "allow_once" }, { kind: "reject_once" }],
		});
		expect(JSON.stringify(params)).toContain("rm -r build");
		expect(
			(permissionParams("s1", open, "Overwrite?", "") as { toolCall: { toolCallId: string } }).toolCall.toolCallId,
		).toBe("b");
		expect(
			(permissionParams("s1", [], "Ok?", "") as { toolCall: { toolCallId: string } }).toolCall.toolCallId,
		).toMatch(/^confirm-/);
		expect(permissionAllowed({ outcome: { outcome: "selected", optionId: "allow-once" } })).toBe(true);
		expect(permissionAllowed({ outcome: { outcome: "selected", optionId: "reject-once" } })).toBe(false);
		expect(permissionAllowed({ outcome: { outcome: "cancelled" } })).toBe(false);
		expect(permissionAllowed(null)).toBe(false);
		expect(permissionAllowed("yes")).toBe(false);
	});

	it("denies on a client error or an aborted dialog and keeps the other dialogs closed", async () => {
		const ui = acpUiContext(async () => {
			throw new Error("transport closed");
		});
		expect(await ui.confirm("Allow bash?", "x")).toBe(false);
		const asked = vi.fn(async () => true);
		const aborted = new AbortController();
		aborted.abort();
		expect(await acpUiContext(asked).confirm("t", "m", { signal: aborted.signal })).toBe(false);
		expect(asked).not.toHaveBeenCalled();
		expect(await acpUiContext(asked).select("pick", ["a", "b"])).toBeUndefined();
		expect(await acpUiContext(asked).input("name")).toBeUndefined();
	});

	// A cancelled tool call must not wait for a client that never answers session/request_permission.
	it("denies at once when the dialog is aborted while the client has not answered", async () => {
		const ui = acpUiContext(() => new Promise<boolean>(() => {}));
		const controller = new AbortController();
		const answer = ui.confirm("Allow bash?", "x", { signal: controller.signal });

		controller.abort();

		expect(await answer).toBe(false);
	});

	it("keeps the client's answer when the dialog is not aborted", async () => {
		const controller = new AbortController();
		expect(await acpUiContext(async () => true).confirm("t", "m", { signal: controller.signal })).toBe(true);
	});

	it("builds edit diffs from the call's arguments and spots credential errors", () => {
		expect(
			editDiffs("edit", { path: "src/a.ts", edits: [{ oldText: "x", newText: "y" }, { oldText: 1 }] }, "/repo"),
		).toEqual([{ type: "diff", path: "/repo/src/a.ts", oldText: "x", newText: "y" }]);
		expect(editDiffs("edit", { path: "/abs.ts", edits: "no" }, "/repo")).toEqual([]);
		expect(editDiffs("write", { path: "a", content: "b" }, "/repo")).toEqual([]);
		expect(isAuthError('No API key found for provider "anthropic"')).toBe(true);
		expect(isAuthError("HTTP 401 Unauthorized")).toBe(true);
		expect(isAuthError("catalog includes nothing")).toBe(false);
		expect(isAuthError("rate limited")).toBe(false);
	});
});

describe("runAcpMode permissions and diffs", () => {
	async function turn(answer: "allow-once" | "reject-once" | "error"): Promise<{
		updates: Array<Record<string, unknown>>;
		permission: Record<string, unknown> | undefined;
		file: string;
	}> {
		// One test may run several turns: lines of an earlier turn must not answer this one's waits.
		io.lines = [];
		const harness = await createHarness();
		const stdin = new PassThrough();
		const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
		Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
		try {
			const runtime = {
				services: { modelRuntime: harness.session.modelRuntime },
				session: harness.session,
			} as unknown as AgentSessionRuntime;
			const file = join(harness.tempDir, "a.txt");
			writeFileSync(file, "old line\n");
			// Since main's #465 an edit needs a read of the file first (tools.edit.requireReadBeforeEdit).
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" }, { id: "r1" }), { stopReason: "toolUse" }),
				fauxAssistantMessage(
					fauxToolCall(
						"edit",
						{ path: "a.txt", edits: [{ oldText: "old line", newText: "new line" }] },
						{ id: "e1" },
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			// A guard that asks before every edit, as the permission gate asks before a risky call.
			const askingGuard = (nycode: ExtensionAPI): void => {
				nycode.on("tool_call", async (event, ctx) =>
					event.toolName === "edit" && !(await ctx.ui.confirm("Allow edit?", "a.txt"))
						? { block: true, reason: "denied by the client" }
						: undefined,
				);
			};
			const done = runAcpMode(runtime, {
				resolveProjectTrust: async () => true,
				resourceLoaderOptions: { extensionFactories: [{ name: "asking-guard", factory: askingGuard }] },
			});
			const write = (message: object) => stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
			write({ id: 1, method: "session/new", params: { cwd: harness.tempDir, mcpServers: [] } });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 1)).toBe(true), { timeout: 10_000 });
			const sessionId = messages().find((m) => m.id === 1)?.result?.sessionId;
			write({ id: 2, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "edit" }] } });
			await vi.waitFor(() => expect(messages().some((m) => m.method === "session/request_permission")).toBe(true), {
				timeout: 10_000,
			});
			const permission = messages().find((m) => m.method === "session/request_permission");
			write(
				answer === "error"
					? { id: permission?.id, error: { code: -32603, message: "client failed" } }
					: { id: permission?.id, result: { outcome: { outcome: "selected", optionId: answer } } },
			);
			await vi.waitFor(() => expect(messages().some((m) => m.id === 2)).toBe(true), { timeout: 10_000 });
			stdin.end();
			await done;
			const updates = updatesOf(messages());
			return { updates, permission: permission?.params, file: readFileSync(file, "utf8") };
		} finally {
			if (realStdin) Object.defineProperty(process, "stdin", realStdin);
			harness.cleanup();
		}
	}

	it("asks the client on the running call, applies the edit when allowed and reports its diff", async () => {
		const { updates, permission, file } = await turn("allow-once");
		expect(permission).toMatchObject({ toolCall: { toolCallId: "e1", title: "Allow edit?" } });
		expect(file).toBe("new line\n");
		const end = updates.find((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === "e1");
		expect(end?.status).toBe("completed");
		expect(end?.content).toContainEqual({
			type: "diff",
			path: expect.stringMatching(/\/a\.txt$/),
			oldText: "old line",
			newText: "new line",
		});
	});

	it("blocks the call when the client rejects or answers with an error", async () => {
		for (const answer of ["reject-once", "error"] as const) {
			const { updates, file } = await turn(answer);
			expect(file).toBe("old line\n");
			expect(updates.find((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === "e1")?.status).toBe(
				"failed",
			);
		}
	});
});

// Audit finding 20: a saved session reopens with session/load (its conversation replayed as updates), and
// session/set_mode switches the agent's permission mode and tells every session.
describe("session/load and session/set_mode", () => {
	it("replays saved messages as chunks and finished tool calls", () => {
		const updates = replayUpdates(
			[
				{ role: "user", content: "hello", timestamp: 1 },
				{
					...fauxAssistantMessage([
						fauxToolCall("edit", { path: "a.ts", edits: [{ oldText: "a", newText: "b" }] }, { id: "c1" }),
					]),
					content: [
						{ type: "thinking", thinking: "plan" },
						{ type: "text", text: "editing" },
						{
							type: "toolCall",
							id: "c1",
							name: "edit",
							arguments: { path: "a.ts", edits: [{ oldText: "a", newText: "b" }] },
						},
					],
				} as never,
				{
					role: "toolResult",
					toolCallId: "c1",
					toolName: "edit",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 3,
				},
				{ role: "custom", customType: "notice", content: "live only", display: true, timestamp: 4 } as never,
			],
			"/repo",
		);
		expect(updates.map((u) => u.sessionUpdate)).toEqual([
			"user_message_chunk",
			"agent_thought_chunk",
			"agent_message_chunk",
			"tool_call",
			"tool_call_update",
		]);
		expect(updates[4]).toMatchObject({
			status: "completed",
			content: [{ type: "content" }, { type: "diff", path: "/repo/a.ts", oldText: "a", newText: "b" }],
		});
	});

	it("reloads a session it created and switches modes for all sessions", async () => {
		const harness = await createHarness();
		const stdin = new PassThrough();
		const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
		Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
		const savedMode = process.env.NYCODE_PERMISSION_MODE;
		try {
			const runtime = {
				services: { modelRuntime: harness.session.modelRuntime },
				session: harness.session,
			} as unknown as AgentSessionRuntime;
			harness.setResponses([fauxAssistantMessage("first answer")]);
			const done = runAcpMode(runtime, { resolveProjectTrust: async () => true });
			const write = (message: object) => stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
			write({ id: 1, method: "session/new", params: { cwd: harness.tempDir, mcpServers: [] } });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 1)).toBe(true), { timeout: 10_000 });
			const created = messages().find((m) => m.id === 1)?.result;
			if (!created) throw new Error("session/new was not answered");
			expect(created.modes?.availableModes.map((m) => m.id)).toEqual(["default", "acceptEdits", "plan"]);
			write({
				id: 2,
				method: "session/prompt",
				params: { sessionId: created.sessionId, prompt: [{ type: "text", text: "remember me" }] },
			});
			await vi.waitFor(() => expect(messages().some((m) => m.id === 2)).toBe(true), { timeout: 10_000 });
			io.lines = [];
			write({
				id: 3,
				method: "session/load",
				params: { sessionId: created.sessionId, cwd: harness.tempDir, mcpServers: [] },
			});
			write({ id: 4, method: "session/load", params: { sessionId: "nope", cwd: harness.tempDir, mcpServers: [] } });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 4)).toBe(true), { timeout: 10_000 });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 3)).toBe(true), { timeout: 10_000 });
			const replayed = updatesOf(messages());
			expect(replayed).toContainEqual({
				sessionUpdate: "user_message_chunk",
				content: { type: "text", text: "remember me" },
			});
			expect(replayed).toContainEqual({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "first answer" },
			});
			expect(messages().find((m) => m.id === 3)?.result?.modes?.currentModeId).toBeTypeOf("string");
			expect(messages().find((m) => m.id === 4)?.error?.code).toBe(-32602);
			io.lines = [];
			write({ id: 5, method: "session/set_mode", params: { sessionId: created.sessionId, modeId: "plan" } });
			write({ id: 6, method: "session/set_mode", params: { sessionId: created.sessionId, modeId: "yolo" } });
			await vi.waitFor(() => expect(messages().some((m) => m.id === 6)).toBe(true), { timeout: 10_000 });
			expect(messages().find((m) => m.id === 5)?.result).toEqual({});
			expect(messages().find((m) => m.id === 6)?.error?.code).toBe(-32602);
			expect(process.env.NYCODE_PERMISSION_MODE).toBe("plan");
			// Reloading replaced the first copy of the session, so one session is told.
			expect(messages().filter((m) => m.params?.update?.sessionUpdate === "current_mode_update")).toEqual([
				expect.objectContaining({
					params: {
						sessionId: created.sessionId,
						update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
					},
				}),
			]);
			stdin.end();
			await done;
		} finally {
			if (savedMode === undefined) delete process.env.NYCODE_PERMISSION_MODE;
			else process.env.NYCODE_PERMISSION_MODE = savedMode;
			if (realStdin) Object.defineProperty(process, "stdin", realStdin);
			harness.cleanup();
		}
	});
});
