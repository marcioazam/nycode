// ExtensionRunner: context creation, error handling, message, entry and tool renderers, flags, before_agent_start.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createEventBus } from "../../../../src/core/event-bus.ts";
import {
	createExtensionRuntime,
	discoverAndLoadExtensions,
	loadExtensionFromFactory,
} from "../../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../../src/core/extensions/runner.ts";
import type { ExtensionUIContext, MarkdownMessageType } from "../../../../src/core/extensions/types.ts";
import { buildSystemPrompt } from "../../../../src/core/prompts/system-prompt.ts";
import {
	extensionActions,
	extensionContextActions,
	extensionsDir,
	modelRegistry,
	sessionManager,
	tempDir,
} from "./runner-test-support.ts";

describe("ExtensionRunner", () => {
	describe("context creation", () => {
		it("exposes the current abort signal on ExtensionContext", async () => {
			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const controller = new AbortController();

			runner.bindCore(extensionActions, {
				...extensionContextActions,
				getSignal: () => controller.signal,
			});

			const ctx = runner.createContext();
			expect(ctx.signal).toBe(controller.signal);
			expect(ctx.signal?.aborted).toBe(false);

			controller.abort();
			expect(ctx.signal?.aborted).toBe(true);
		});

		it("exposes print mode and hasUI false by default", async () => {
			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			runner.bindCore(extensionActions, extensionContextActions);

			const ctx = runner.createContext();
			expect(ctx.mode).toBe("print");
			expect(ctx.hasUI).toBe(false);
		});

		it("exposes project trust state on ExtensionContext", async () => {
			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			runner.bindCore(extensionActions, {
				...extensionContextActions,
				isProjectTrusted: () => false,
			});

			const ctx = runner.createContext();
			expect(ctx.isProjectTrusted()).toBe(false);
		});

		it("exposes rpc mode with hasUI true when an RPC UI context is provided", async () => {
			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			runner.bindCore(extensionActions, extensionContextActions);
			runner.setUIContext({} as ExtensionUIContext, "rpc");

			const ctx = runner.createContext();
			expect(ctx.mode).toBe("rpc");
			expect(ctx.hasUI).toBe(true);
		});

		it("exposes tui mode with hasUI true when a TUI UI context is provided", async () => {
			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			runner.bindCore(extensionActions, extensionContextActions);
			runner.setUIContext({} as ExtensionUIContext, "tui");

			const ctx = runner.createContext();
			expect(ctx.mode).toBe("tui");
			expect(ctx.hasUI).toBe(true);
		});
	});

	describe("error handling", () => {
		it("calls error listeners when handler throws", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.on("context", async () => {
						throw new Error("Handler error!");
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "throws.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
			runner.onError((err) => {
				errors.push(err);
			});

			// Emit context event which will trigger the throwing handler
			await runner.emitContext([]);

			expect(errors.length).toBe(1);
			expect(errors[0].error).toContain("Handler error!");
			expect(errors[0].event).toBe("context");
		});

		// Regression test for #9068.
		it("fails closed when a user_bash handler throws", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.on("user_bash", async () => {
						throw new Error("Routing failed");
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "throws.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const errors: Array<{ event: string; error: string }> = [];
			runner.onError((error) => errors.push(error));

			await expect(
				runner.emitUserBash({ type: "user_bash", command: "pwd", excludeFromContext: false, cwd: tempDir }),
			).rejects.toThrow("Routing failed");
			expect(errors).toMatchObject([{ event: "user_bash", error: "Routing failed" }]);
		});

		// Regression test for #9068.
		it.each([
			["an empty object", "{}"],
			["null operations", "{ operations: null }"],
			["operations without exec", "{ operations: {} }"],
			["a null result", "{ result: null }"],
			["an incomplete result", '{ result: { output: "handled" } }'],
			[
				"operations and a result",
				'{ operations: { exec: async () => ({ exitCode: 0 }) }, result: { output: "handled", exitCode: 0, cancelled: false, truncated: false } }',
			],
		])("fails closed when a user_bash handler returns %s", async (_description, handlerResult) => {
			const extCode = `
				export default function(nycode) {
					nycode.on("user_bash", async () => (${handlerResult}));
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "invalid-result.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const errors: Array<{ event: string; error: string }> = [];
			runner.onError((error) => errors.push(error));

			await expect(
				runner.emitUserBash({ type: "user_bash", command: "pwd", excludeFromContext: false, cwd: tempDir }),
			).rejects.toThrow("Invalid user_bash handler result");
			expect(errors).toMatchObject([
				{ event: "user_bash", error: expect.stringContaining("Invalid user_bash handler result") },
			]);
		});

		it("accepts valid user_bash operations and result overrides", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.on("user_bash", async (event) => {
						if (event.command === "operations") {
							return { operations: { exec: async () => ({ exitCode: 0 }) } };
						}
						return { result: { output: "handled", exitCode: 0, cancelled: false, truncated: false } };
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "valid-results.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const event = { type: "user_bash" as const, excludeFromContext: false, cwd: tempDir };

			const operations = await runner.emitUserBash({ ...event, command: "operations" });
			expect(operations).toEqual({ operations: { exec: expect.any(Function) } });
			await expect(runner.emitUserBash({ ...event, command: "result" })).resolves.toEqual({
				result: { output: "handled", exitCode: 0, cancelled: false, truncated: false },
			});
		});
	});

	describe("message and entry renderers", () => {
		it("gets Markdown transformers in extension load order", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.registerMarkdownTransformer((markdown) => markdown);
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "markdown-renderer-a.ts"), extCode);
			fs.writeFileSync(path.join(extensionsDir, "markdown-renderer-b.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			expect(runner.getMarkdownTransformers()).toHaveLength(2);
		});

		it("runs Markdown transformers only on their message types", async () => {
			fs.writeFileSync(
				path.join(extensionsDir, "markdown-default.ts"),
				`export default function(nycode) { nycode.registerMarkdownTransformer((markdown) => markdown + " default"); }`,
			);
			fs.writeFileSync(
				path.join(extensionsDir, "markdown-opt-in.ts"),
				`export default function(nycode) {
					nycode.registerMarkdownTransformer((markdown) => markdown + " opt-in", {
						messageTypes: ["assistant", "changelog"],
					});
				}`,
			);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const transformers = runner.getMarkdownTransformers();
			const apply = (messageType: MarkdownMessageType) =>
				transformers.reduce(
					(markdown, transformer) =>
						transformer(markdown, { messageType, isStreaming: false, availableWidth: 80 }),
					"text",
				);

			expect(apply("user")).toBe("text default");
			expect(apply("assistant-thinking")).toBe("text default");
			expect(apply("assistant")).toBe("text default opt-in");
			expect(apply("changelog")).toBe("text opt-in");
			expect(apply("custom")).toBe("text");
		});

		it("gets message renderer by type", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.registerMessageRenderer("my-type", (message, options, theme) => null);
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "renderer.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			const renderer = runner.getMessageRenderer("my-type");
			expect(renderer).toBeDefined();

			const missing = runner.getMessageRenderer("not-exists");
			expect(missing).toBeUndefined();
		});

		it("gets entry renderer by type", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.registerEntryRenderer("my-entry", (entry, options, theme) => null);
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "entry-renderer.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			expect(runner.getEntryRenderer("my-entry")).toBeDefined();
			expect(runner.getEntryRenderer("not-exists")).toBeUndefined();
		});
	});

	describe("flags", () => {
		it("collects flags from extensions", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.registerFlag("my-flag", {
						description: "My flag",
						handler: async () => {},
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "with-flag.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const flags = runner.getFlags();

			expect(flags.has("my-flag")).toBe(true);
		});

		it("keeps first flag when two extensions register the same name", async () => {
			const first = `
				export default function(nycode) {
					nycode.registerFlag("shared-flag", {
						description: "first",
						type: "boolean",
						default: true,
					});
				}
			`;
			const second = `
				export default function(nycode) {
					nycode.registerFlag("shared-flag", {
						description: "second",
						type: "boolean",
						default: false,
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "a-first.ts"), first);
			fs.writeFileSync(path.join(extensionsDir, "b-second.ts"), second);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const flags = runner.getFlags();

			expect(flags.get("shared-flag")?.description).toBe("first");
			expect(result.runtime.flagValues.get("shared-flag")).toBe(true);
		});

		it("rejects default values that do not match the flag type", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.registerFlag("safe-mode", {
						type: "boolean",
						default: "false",
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "bad-flag-default.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);

			expect(result.extensions).toHaveLength(0);
			expect(result.errors[0]?.error).toContain(
				'Invalid default for flag "safe-mode": expected boolean, got string',
			);
			expect(result.runtime.flagValues.has("safe-mode")).toBe(false);
		});

		it("can set flag values", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.registerFlag("test-flag", {
						description: "Test flag",
						handler: async () => {},
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "flag.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			// Setting a flag value should not throw
			runner.setFlagValue("--test-flag", true);

			// The flag values are stored in the shared runtime
			expect(result.runtime.flagValues.get("--test-flag")).toBe(true);
		});
	});

	describe("before_agent_start", () => {
		it("keeps ctx.getSystemPrompt() in sync with chained system prompt updates", async () => {
			const extCode1 = `
				export default function(nycode) {
					nycode.on("before_agent_start", async (_event, ctx) => {
						return {
							systemPrompt: ctx.getSystemPrompt() + "\\nfirst",
						};
					});
				}
			`;
			const extCode2 = `
				export default function(nycode) {
					nycode.on("before_agent_start", async (_event, ctx) => {
						return {
							systemPrompt: ctx.getSystemPrompt() + "\\nsecond",
						};
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "before-agent-start-1.ts"), extCode1);
			fs.writeFileSync(path.join(extensionsDir, "before-agent-start-2.ts"), extCode2);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			expect(result.errors).toEqual([]);
			expect(result.extensions).toHaveLength(2);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const errors: string[] = [];
			runner.onError((error) => errors.push(error.error));
			runner.bindCore(extensionActions, extensionContextActions);

			const chained = await runner.emitBeforeAgentStart(
				{ messageType: "user", prompt: "hello" },
				{
					cwd: tempDir,
					customPrompt: "base",
				},
			);

			expect(errors).toEqual([]);
			expect(chained.messages).toEqual([]);
			expect(buildSystemPrompt(chained.systemPromptOptions)).toMatch(/base[\s\S]*\nfirst\nsecond$/);
		});
	});

	// Issue #10285: the MCP extension renders calls to tools that are not registered.
	it("resolves tool renderers in extension load order, each able to defer to the next", async () => {
		const runtime = createExtensionRuntime();
		const eventBus = createEventBus();
		const renderCall = () => ({ render: () => [], invalidate: () => {} });
		const first = await loadExtensionFromFactory(
			(nycode) => nycode.registerToolRenderer((toolName, next) => (toolName === "a" ? { renderCall } : next())),
			tempDir,
			eventBus,
			runtime,
		);
		const second = await loadExtensionFromFactory(
			(nycode) => nycode.registerToolRenderer((_toolName, next) => next() ?? { renderShell: "self" }),
			tempDir,
			eventBus,
			runtime,
		);
		const runner = new ExtensionRunner([first, second], runtime, tempDir, sessionManager, modelRegistry);

		expect(runner.resolveToolRenderers("a", () => undefined)).toEqual({ renderCall });
		expect(runner.resolveToolRenderers("b", () => undefined)).toEqual({ renderShell: "self" });
		expect(runner.resolveToolRenderers("b", () => ({ renderCall }))).toEqual({ renderCall });
	});
});
