import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { AssistantMessage } from "@nycode/ai";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import questionnaireExtension from "../../../examples/extensions/dialogs/questionnaire.ts";
import fileTriggerExtension from "../../../examples/extensions/input-and-events/file-trigger.ts";
import inlineBashExtension from "../../../examples/extensions/input-and-events/inline-bash.ts";
import handoffExtension from "../../../examples/extensions/sessions/handoff.ts";
import summarizeExtension from "../../../examples/extensions/sessions/summarize.ts";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionToolContext,
	RegisteredCommand,
	ToolDefinition,
} from "../../../src/core/extensions/types.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";

function makeAssistantMessage(
	overrides: Partial<AssistantMessage> & { stopReason: AssistantMessage["stopReason"] },
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-5.2",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		timestamp: Date.now(),
		...overrides,
	};
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms`);
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
}

describe("example extensions misc low findings", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("questionnaire duplicate question ids (S02R0-010)", () => {
		it("returns an error result without opening UI when question ids are duplicated", async () => {
			let tool: ToolDefinition | undefined;
			const api = {
				registerTool(def: ToolDefinition) {
					tool = def;
				},
			} as unknown as ExtensionAPI;

			questionnaireExtension(api);
			expect(tool).toBeDefined();

			const custom = vi.fn();
			const ctx = {
				mode: "tui",
				ui: { custom },
			} as unknown as ExtensionToolContext;

			const res = await tool!.execute(
				"call-dup",
				{
					questions: [
						{ id: "a", prompt: "First?", options: [{ value: "1", label: "One" }] },
						{ id: "a", prompt: "Second?", options: [{ value: "2", label: "Two" }] },
					],
				},
				undefined,
				undefined,
				ctx,
			);

			expect(custom).not.toHaveBeenCalled();
			const text = res.content[0]?.type === "text" ? res.content[0].text : "";
			expect(text).toMatch(/duplicate/i);
			expect((res.details as { cancelled: boolean }).cancelled).toBe(true);
		});
	});

	describe("summarize completion status handling (S02R3-12)", () => {
		function setupSummarize() {
			let command: Omit<RegisteredCommand, "name"> | undefined;
			const api = {
				registerCommand(_name: string, options: Omit<RegisteredCommand, "name">) {
					command = options;
				},
			} as unknown as ExtensionAPI;

			summarizeExtension(api);
			if (!command) throw new Error("summarize extension did not register /summarize");
			return command;
		}

		function makeSummarizeCtx(completeImpl: () => Promise<AssistantMessage>) {
			const notify = vi.fn();
			const custom = vi.fn();
			const ctx = {
				mode: "tui",
				hasUI: true,
				sessionManager: {
					getBranch: () => [
						{
							type: "message",
							message: { role: "user", content: "Summarize our work so far." },
						},
					],
				},
				modelRegistry: {
					find: () => ({ id: "gpt-5.2", provider: "openai" }),
					hasConfiguredAuth: () => true,
					complete: vi.fn(completeImpl),
				},
				ui: { notify, custom },
			} as unknown as ExtensionCommandContext;
			return { ctx, notify, custom };
		}

		it("notifies provider error with errorMessage and does not open summary UI", async () => {
			const command = setupSummarize();
			const { ctx, notify, custom } = makeSummarizeCtx(async () =>
				makeAssistantMessage({ stopReason: "error", errorMessage: "rate limit exceeded" }),
			);

			await command.handler("", ctx);

			expect(custom).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringContaining("rate limit exceeded"), "error");
		});

		it("notifies truncation on stopReason length and does not open summary UI", async () => {
			const command = setupSummarize();
			const { ctx, notify, custom } = makeSummarizeCtx(async () =>
				makeAssistantMessage({
					stopReason: "length",
					content: [{ type: "text", text: "Partial summary that got cut" }],
				}),
			);

			await command.handler("", ctx);

			expect(custom).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringMatching(/truncat|length/i), "error");
		});

		it("notifies when stopReason is aborted and does not open summary UI", async () => {
			const command = setupSummarize();
			const { ctx, notify, custom } = makeSummarizeCtx(async () => makeAssistantMessage({ stopReason: "aborted" }));

			await command.handler("", ctx);

			expect(custom).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringMatching(/abort|cancel/i), "warning");
		});

		it("notifies when completion returns empty text and does not open summary UI", async () => {
			const command = setupSummarize();
			const { ctx, notify, custom } = makeSummarizeCtx(async () =>
				makeAssistantMessage({ stopReason: "stop", content: [{ type: "text", text: "   " }] }),
			);

			await command.handler("", ctx);

			expect(custom).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringMatching(/empty/i), "warning");
		});

		it("opens summary UI when completion stops normally with text", async () => {
			const command = setupSummarize();
			const { ctx, custom } = makeSummarizeCtx(async () =>
				makeAssistantMessage({
					stopReason: "stop",
					content: [{ type: "text", text: "## Summary\nAll good." }],
				}),
			);

			await command.handler("", ctx);

			expect(custom).toHaveBeenCalledOnce();
		});
	});

	describe("handoff completion status handling (S02R3-18)", () => {
		function setupHandoff() {
			let command: Omit<RegisteredCommand, "name"> | undefined;
			const api = {
				registerCommand(_name: string, options: Omit<RegisteredCommand, "name">) {
					command = options;
				},
			} as unknown as ExtensionAPI;

			handoffExtension(api);
			if (!command) throw new Error("handoff extension did not register /handoff");
			return command;
		}

		function makeHandoffCtx(completeImpl: () => Promise<AssistantMessage>) {
			const notify = vi.fn();
			const editor = vi.fn(async () => undefined);
			const theme = {
				fg: (_color: string, text: string) => text,
				bold: (text: string) => text,
			};
			const ctx = {
				mode: "tui",
				hasUI: true,
				model: { id: "gpt-5.2", provider: "openai" },
				sessionManager: {
					getBranch: () => [
						{
							type: "message",
							id: "m1",
							timestamp: new Date().toISOString(),
							message: { role: "user", content: "Let us build feature X", timestamp: Date.now() },
						},
					],
					getSessionFile: () => "/tmp/session.jsonl",
				},
				modelRegistry: {
					complete: vi.fn(completeImpl),
				},
				ui: {
					notify,
					editor,
					custom: <T>(factory: (tui: unknown, theme: unknown, kb: unknown, done: (val: T) => void) => unknown) =>
						new Promise<T>((resolve) => {
							factory({ requestRender: vi.fn() }, theme, {}, resolve);
						}),
				},
				newSession: vi.fn(async () => ({ cancelled: false })),
			} as unknown as ExtensionCommandContext;
			return { ctx, notify, editor };
		}

		it("surfaces provider error without seeding editor or reporting Cancelled", async () => {
			const command = setupHandoff();
			const { ctx, notify, editor } = makeHandoffCtx(async () =>
				makeAssistantMessage({ stopReason: "error", errorMessage: "upstream 503" }),
			);

			await command.handler("implement phase two", ctx);

			expect(editor).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringContaining("upstream 503"), "error");
			expect(notify).not.toHaveBeenCalledWith("Cancelled", "info");
		});

		it("surfaces truncation on stopReason length without seeding editor", async () => {
			const command = setupHandoff();
			const { ctx, notify, editor } = makeHandoffCtx(async () =>
				makeAssistantMessage({
					stopReason: "length",
					content: [{ type: "text", text: "## Context\nIncomplete..." }],
				}),
			);

			await command.handler("implement phase two", ctx);

			expect(editor).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringMatching(/truncat|length/i), "error");
			expect(notify).not.toHaveBeenCalledWith("Cancelled", "info");
		});

		it("surfaces empty output without seeding editor", async () => {
			const command = setupHandoff();
			const { ctx, notify, editor } = makeHandoffCtx(async () =>
				makeAssistantMessage({ stopReason: "stop", content: [{ type: "text", text: "   " }] }),
			);

			await command.handler("implement phase two", ctx);

			expect(editor).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringMatching(/empty/i), "error");
			expect(notify).not.toHaveBeenCalledWith("Cancelled", "info");
		});

		it("surfaces thrown completion errors instead of reporting Cancelled", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const command = setupHandoff();
			const { ctx, notify, editor } = makeHandoffCtx(async () => {
				throw new Error("network reset");
			});

			await command.handler("implement phase two", ctx);

			expect(editor).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(expect.stringContaining("network reset"), "error");
			expect(notify).not.toHaveBeenCalledWith("Cancelled", "info");
		});

		it("reports Cancelled only on abort", async () => {
			const command = setupHandoff();
			const { ctx, notify, editor } = makeHandoffCtx(async () => makeAssistantMessage({ stopReason: "aborted" }));

			await command.handler("implement phase two", ctx);

			expect(editor).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith("Cancelled", "info");
		});

		it("passes generated prompt to editor when completion succeeds", async () => {
			const command = setupHandoff();
			const { ctx, editor } = makeHandoffCtx(async () =>
				makeAssistantMessage({
					stopReason: "stop",
					content: [{ type: "text", text: "## Context\nReady for phase two." }],
				}),
			);

			await command.handler("implement phase two", ctx);

			expect(editor).toHaveBeenCalledWith("Edit handoff prompt", "## Context\nReady for phase two.");
		});
	});

	describe("inline-bash dollar replacement metacharacters (S02R6-1)", () => {
		it("preserves literal $&, $`, $', $$, and $1 sequences from command stdout and errors", async () => {
			let inputHandler:
				| ((
						event: { text: string; images?: unknown[] },
						ctx: ExtensionContext,
				  ) => Promise<{ action: string; text?: string }>)
				| undefined;

			const exec = vi.fn(async (_cmd: string, args: string[]) => {
				const expr = args[1];
				if (expr === "amp") return { stdout: "$&\n", stderr: "", code: 0 };
				if (expr === "tokens") return { stdout: "$` $' $$ $1\n", stderr: "", code: 0 };
				if (expr === "boom") throw new Error("bad $& error");
				return { stdout: "", stderr: "", code: 0 };
			});

			const api = {
				on(event: string, handler: typeof inputHandler) {
					if (event === "input") inputHandler = handler;
				},
				exec,
			} as unknown as ExtensionAPI;

			inlineBashExtension(api);
			expect(inputHandler).toBeDefined();

			const ctx = { hasUI: false } as unknown as ExtensionContext;

			const ampResult = await inputHandler!({ text: "prefix !{amp} suffix" }, ctx);
			expect(ampResult).toEqual({ action: "transform", text: "prefix $& suffix", images: undefined });

			const tokenResult = await inputHandler!({ text: "x !{tokens} y" }, ctx);
			expect(tokenResult).toEqual({ action: "transform", text: "x $` $' $$ $1 y", images: undefined });

			const errResult = await inputHandler!({ text: "err !{boom} end" }, ctx);
			expect(errResult).toEqual({ action: "transform", text: "err [error: bad $& error] end", images: undefined });
		});
	});

	describe("file-trigger missing trigger file startup (S02R7-1)", () => {
		const triggerFile = "/tmp/agent-trigger.txt";

		afterEach(() => {
			rmSync(triggerFile, { force: true });
		});

		it("starts cleanly when trigger file does not exist and fires on later write", async () => {
			rmSync(triggerFile, { force: true });
			expect(existsSync(triggerFile)).toBe(false);

			const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => Promise<void>>();
			const sendMessage = vi.fn();
			const api = {
				on(event: string, handler: (event: unknown, ctx: ExtensionContext) => Promise<void>) {
					handlers.set(event, handler);
				},
				sendMessage,
			} as unknown as ExtensionAPI;

			fileTriggerExtension(api);
			const onStart = handlers.get("session_start");
			expect(onStart).toBeDefined();

			const ctx = { hasUI: false } as unknown as ExtensionContext;
			try {
				await onStart!({}, ctx);
				expect(existsSync(triggerFile)).toBe(true);

				writeFileSync(triggerFile, "Run the tests\n", "utf-8");
				await waitFor(() => sendMessage.mock.calls.length > 0);

				expect(sendMessage).toHaveBeenCalledWith(
					{
						customType: "file-trigger",
						content: "External trigger: Run the tests",
						display: true,
					},
					{ triggerTurn: true },
				);
			} finally {
				await handlers.get("session_shutdown")?.({}, ctx);
			}
		});
	});
});
