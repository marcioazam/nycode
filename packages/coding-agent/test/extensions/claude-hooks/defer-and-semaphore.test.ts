import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import { type DeferredToolCallPayload, deferredToolCallSlot } from "../../../src/extensions/_shared/hooks/slots.ts";
import { setAgentRunner } from "../../../src/extensions/_shared/seams/agent-run.ts";
import { withStatusMessage } from "../../../src/extensions/claude-hooks/bridge/fs-worktree-events.ts";
import claudeHooksExtension from "../../../src/extensions/claude-hooks/index.ts";
import {
	createSemaphore,
	MAX_LLM_HOOK_CONCURRENCY,
	runAgentHook,
} from "../../../src/extensions/claude-hooks/runners.ts";

type StubHandler = (event: unknown, ctx: ExtensionContext) => unknown;

function makeStubApi(settingsHooks: Record<string, unknown> = {}) {
	const handlers = new Map<string, StubHandler[]>();
	const bus = new Map<string, Array<(data: unknown) => void>>();
	const emittedBus: Array<{ channel: string; data: unknown }> = [];
	const entries: Array<{ type: string; data: unknown }> = [];
	const api = {
		on(event: string, fn: StubHandler) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		events: {
			on(channel: string, fn: (data: unknown) => void) {
				const list = bus.get(channel) ?? [];
				list.push(fn);
				bus.set(channel, list);
			},
			emit(channel: string, data: unknown) {
				emittedBus.push({ channel, data });
				for (const fn of bus.get(channel) ?? []) fn(data);
			},
		},
		getSettings: () => ({ hooks: settingsHooks }),
		registerCommand: () => {},
		sendMessage: () => {},
		appendEntry: (type: string, data: unknown) => entries.push({ type, data }),
	} as unknown as ExtensionAPI;
	return {
		api,
		entries,
		emittedBus,
		async emit(event: string, payload: unknown, ctx: ExtensionContext) {
			let last: unknown;
			for (const fn of handlers.get(event) ?? []) last = await fn(payload, ctx);
			return last;
		},
	};
}

describe("LLM hook semaphore (cap 12), statusMessage, and PreToolUse defer", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-hooks-defer-"));
	});

	afterEach(() => {
		setAgentRunner(undefined);
		deferredToolCallSlot.set(undefined);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("caps 25 concurrent runAgentHook calls at MAX_LLM_HOOK_CONCURRENCY (12)", async () => {
		expect(MAX_LLM_HOOK_CONCURRENCY).toBe(12);
		let inFlight = 0;
		let peak = 0;
		setAgentRunner(async () => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, 25));
			inFlight--;
			return '{"hookSpecificOutput":{"permissionDecision":"allow"}}';
		});

		const calls = Array.from({ length: 25 }, (_, i) =>
			runAgentHook({ type: "agent", command: `p-${i}`, prompt: `check ${i}` }, { i }, 5000, "mock-model"),
		);
		const results = await Promise.all(calls);
		expect(results.every((r) => r.code === 0)).toBe(true);
		expect(peak).toBeLessThanOrEqual(12);
		expect(peak).toBeGreaterThan(1);
	});

	it("aborts queued semaphore waiters cleanly without leaking permits", async () => {
		const sem = createSemaphore(1);
		const release1 = await sem.acquire();
		expect(sem.active).toBe(1);

		const ctrl = new AbortController();
		const queued = sem.acquire(ctrl.signal);
		expect(sem.pending).toBe(1);
		ctrl.abort();
		await expect(queued).rejects.toMatchObject({ name: "AbortError" });
		expect(sem.pending).toBe(0);

		release1();
		expect(sem.active).toBe(0);
		const release2 = await sem.acquire();
		expect(sem.active).toBe(1);
		release2();
	});

	it("displays and clears statusMessage via ctx.ui.setWorkingMessage", async () => {
		const seen: Array<string | undefined> = [];
		const ctx = {
			ui: {
				setWorkingMessage: (msg?: string) => seen.push(msg),
			},
		} as unknown as ExtensionContext;
		await withStatusMessage(ctx, "Running lint hook...", async () => {
			await withStatusMessage(ctx, "Running typecheck hook...", async () => {
				expect(seen).toEqual(["Running lint hook...", "Running typecheck hook..."]);
			});
			expect(seen[seen.length - 1]).toBe("Running lint hook...");
		});
		expect(seen[seen.length - 1]).toBeUndefined();
	});

	it("handles PreToolUse defer in headless mode (emits deferred_tool_call) and falls through to ask in interactive UI", async () => {
		const deferHook = {
			type: "command",
			command: `printf '%s' '{"hookSpecificOutput":{"permissionDecision":"defer","permissionDecisionReason":"needs CI approval"}}'`,
			statusMessage: "Checking deploy policy...",
		};
		const stub = makeStubApi({
			PreToolUse: [{ matcher: "Bash", hooks: [deferHook] }],
		});
		claudeHooksExtension(stub.api);

		const workingMsgs: Array<string | undefined> = [];
		const deferredReceived: DeferredToolCallPayload[] = [];
		deferredToolCallSlot.set((payload) => deferredReceived.push(payload));

		const headlessCtx = {
			cwd: tmpDir,
			hasUI: false,
			sessionManager: { getSessionId: () => "sess-defer-42", getSessionFile: () => undefined },
			ui: {
				notify: () => {},
				confirm: vi.fn(async () => false),
				setWorkingMessage: (msg?: string) => workingMsgs.push(msg),
			},
			abort: vi.fn(),
			isProjectTrusted: () => false,
		} as unknown as ExtensionContext;
		await stub.emit("session_start", { reason: "startup" }, headlessCtx);

		const headlessResult = (await stub.emit(
			"tool_call",
			{ toolCallId: "tc-1", toolName: "bash", input: { command: "deploy.sh" } },
			headlessCtx,
		)) as { block?: boolean; terminate?: boolean; reason?: string };

		expect(headlessResult.block).toBe(true);
		expect(headlessResult.terminate).toBe(true);
		expect(deferredReceived).toHaveLength(1);
		expect(deferredReceived[0]).toMatchObject({
			type: "deferred_tool_call",
			toolCallId: "tc-1",
			toolName: "bash",
			sessionId: "sess-defer-42",
			resumeFlag: "--resume sess-defer-42",
		});
		expect(workingMsgs).toContain("Checking deploy policy...");
		expect(workingMsgs[workingMsgs.length - 1]).toBeUndefined();

		// Interactive UI falls through to confirm ("ask") and proceeds when user approves.
		const confirmSpy = vi.fn(async () => true);
		const uiCtx = {
			...headlessCtx,
			hasUI: true,
			ui: { ...headlessCtx.ui, confirm: confirmSpy },
		} as unknown as ExtensionContext;
		const uiResult = await stub.emit(
			"tool_call",
			{ toolCallId: "tc-2", toolName: "bash", input: { command: "deploy.sh" } },
			uiCtx,
		);
		expect(confirmSpy).toHaveBeenCalledOnce();
		expect(uiResult).toBeUndefined();
	});
});
