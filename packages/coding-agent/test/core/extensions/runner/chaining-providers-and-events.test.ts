// ExtensionRunner: boundary and tool_result chaining, provider registration, command context, event subscriptions, hasHandlers, before_provider_headers.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "../../../../src/core/event-bus.ts";
import {
	createExtensionRuntime,
	discoverAndLoadExtensions,
	loadExtensionFromFactory,
} from "../../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../../src/core/extensions/runner.ts";
import type { ExtensionFactory } from "../../../../src/core/extensions/types.ts";
import {
	extensionActions,
	extensionContextActions,
	extensionsDir,
	modelRegistry,
	providerModelConfig,
	sessionManager,
	tempDir,
} from "./runner-test-support.ts";

describe("ExtensionRunner", () => {
	describe("boundary chaining", () => {
		it("chains shared draft proposals and preserves omitted result fields", async () => {
			const runtime = createExtensionRuntime();
			const eventBus = createEventBus();
			const observations: Array<{ entries: number; continuation: boolean; preview: number }> = [];
			const first = await loadExtensionFromFactory(
				(nycode) => {
					nycode.on("agent_before_settle", (event) => {
						observations.push({
							entries: event.entries.length,
							continuation: event.continue,
							preview: event.context.contextEntries.length,
						});
						event.entries.push({ type: "custom", customType: "first", data: 1 });
						return { continue: true };
					});
				},
				tempDir,
				eventBus,
				runtime,
				"<inline:first>",
			);
			const second = await loadExtensionFromFactory(
				(nycode) => {
					nycode.on("agent_before_settle", (event) => {
						observations.push({
							entries: event.entries.length,
							continuation: event.continue,
							preview: event.context.contextEntries.length,
						});
						return { entries: [] };
					});
				},
				tempDir,
				eventBus,
				runtime,
				"<inline:second>",
			);
			const runner = new ExtensionRunner([first, second], runtime, tempDir, sessionManager, modelRegistry);

			const result = await runner.emitBoundary({ type: "agent_before_settle", outcome: "completed" }, (entries) => ({
				contextEntries: entries.map((entry, index) => ({
					sourceEntry: {
						type: "custom",
						id: `draft-${index}`,
						parentId: null,
						timestamp: "",
						customType: entry.type,
					},
					messages: [],
				})),
				contextMessages: [],
				llmMessages: [],
				pendingMessages: [],
				canContinue: false,
			}));

			expect(observations).toEqual([
				{ entries: 0, continuation: false, preview: 0 },
				{ entries: 1, continuation: true, preview: 1 },
			]);
			expect(result.entries).toEqual([]);
			expect(result.continue).toBe(true);
		});

		it("reports invalid boundary previews and lets later handlers repair the proposal", async () => {
			const runtime = createExtensionRuntime();
			let secondRan = false;
			const first = await loadExtensionFromFactory(
				(nycode) => {
					nycode.on("agent_before_settle", () => ({
						entries: [{ type: "context_edit", targetId: "missing", replacement: null }],
					}));
				},
				tempDir,
				createEventBus(),
				runtime,
				"<inline:invalid>",
			);
			const second = await loadExtensionFromFactory(
				(nycode) => {
					nycode.on("agent_before_settle", (event) => {
						secondRan = true;
						expect(event.entries).toHaveLength(1);
						return { entries: [] };
					});
				},
				tempDir,
				createEventBus(),
				runtime,
				"<inline:repair>",
			);
			const runner = new ExtensionRunner([first, second], runtime, tempDir, sessionManager, modelRegistry);
			const errors: string[] = [];
			runner.onError((error) => errors.push(error.error));

			const result = await runner.emitBoundary({ type: "agent_before_settle", outcome: "completed" }, (entries) => {
				if (entries.some((entry) => entry.type === "context_edit")) throw new Error("Entry missing not found");
				return {
					contextEntries: [],
					contextMessages: [],
					llmMessages: [],
					pendingMessages: [],
					canContinue: false,
				};
			});

			expect(secondRan).toBe(true);
			expect(errors).toContain("Invalid boundary entries: Entry missing not found");
			expect(result.entries).toEqual([]);
			expect(result.valid).toBe(true);
		});

		it("keeps shared mutations made before a handler throws", async () => {
			const runtime = createExtensionRuntime();
			const extension = await loadExtensionFromFactory(
				(nycode) => {
					nycode.on("agent_before_settle", (event) => {
						event.entries.push({ type: "custom", customType: "kept" });
						throw new Error("boundary failed");
					});
				},
				tempDir,
				createEventBus(),
				runtime,
			);
			const runner = new ExtensionRunner([extension], runtime, tempDir, sessionManager, modelRegistry);
			const errors: string[] = [];
			runner.onError((error) => errors.push(error.error));

			const result = await runner.emitBoundary({ type: "agent_before_settle", outcome: "completed" }, () => ({
				contextEntries: [],
				contextMessages: [],
				llmMessages: [],
				pendingMessages: [],
				canContinue: false,
			}));

			expect(result.entries).toMatchObject([{ type: "custom", customType: "kept" }]);
			expect(errors).toEqual(["boundary failed"]);
		});
	});

	describe("tool_result chaining", () => {
		it("chains content modifications across handlers", async () => {
			const extCode1 = `
				export default function(nycode) {
					nycode.on("tool_result", async (event) => {
						return {
							content: [...event.content, { type: "text", text: "ext1" }],
						};
					});
				}
			`;
			const extCode2 = `
				export default function(nycode) {
					nycode.on("tool_result", async (event) => {
						return {
							content: [...event.content, { type: "text", text: "ext2" }],
						};
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "tool-result-1.ts"), extCode1);
			fs.writeFileSync(path.join(extensionsDir, "tool-result-2.ts"), extCode2);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			const chained = await runner.emitToolResult({
				type: "tool_result",
				toolName: "my_tool",
				toolCallId: "call-1",
				input: {},
				content: [{ type: "text", text: "base" }],
				details: { initial: true },
				isError: false,
			});

			expect(chained).toBeDefined();
			const chainedContent = chained?.content;
			expect(chainedContent).toBeDefined();
			expect(chainedContent![0]).toEqual({ type: "text", text: "base" });
			expect(chainedContent).toHaveLength(3);
			const appendedText = chainedContent!
				.slice(1)
				.filter((item): item is { type: "text"; text: string } => item.type === "text")
				.map((item) => item.text);
			expect(appendedText.sort()).toEqual(["ext1", "ext2"]);
		});

		it("preserves previous modifications when later handlers return partial patches", async () => {
			const extCode1 = `
				export default function(nycode) {
					nycode.on("tool_result", async () => {
						return {
							content: [{ type: "text", text: "first" }],
							details: { source: "ext1" },
						};
					});
				}
			`;
			const extCode2 = `
				export default function(nycode) {
					nycode.on("tool_result", async () => {
						return {
							isError: true,
						};
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "tool-result-partial-1.ts"), extCode1);
			fs.writeFileSync(path.join(extensionsDir, "tool-result-partial-2.ts"), extCode2);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			const chained = await runner.emitToolResult({
				type: "tool_result",
				toolName: "my_tool",
				toolCallId: "call-2",
				input: {},
				content: [{ type: "text", text: "base" }],
				details: { initial: true },
				isError: false,
			});

			expect(chained).toEqual({
				content: [{ type: "text", text: "first" }],
				details: { source: "ext1" },
				isError: true,
			});
		});
	});

	describe("provider registration", () => {
		it("bindCore ignores invalid queued registrations and reports extension error", async () => {
			const runtime = createExtensionRuntime();
			runtime.registerProvider(
				"broken-provider",
				{
					streamSimple: () => {
						throw new Error("should not run");
					},
				},
				"/tmp/broken-extension.ts",
			);

			const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
			const errors: string[] = [];
			runner.onError((error) => errors.push(`${error.extensionPath}: ${error.error}`));

			expect(() => runner.bindCore(extensionActions, extensionContextActions)).not.toThrow();
			expect(errors).toEqual([
				'/tmp/broken-extension.ts: Provider broken-provider: "api" is required when registering streamSimple.',
			]);
			await expect(modelRegistry.refresh()).resolves.toMatchObject({ aborted: false });
		});

		it("pre-bind unregister removes all queued registrations for a provider", () => {
			const runtime = createExtensionRuntime();

			runtime.registerProvider("queued-provider", providerModelConfig);
			runtime.registerProvider("queued-provider", {
				...providerModelConfig,
				models: [
					{
						id: "instant-model-2",
						name: "Instant Model 2",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
				],
			});
			expect(runtime.pendingProviderRegistrations).toHaveLength(2);

			runtime.unregisterProvider("queued-provider");
			expect(runtime.pendingProviderRegistrations).toHaveLength(0);
		});

		it("post-bind register and unregister take effect immediately", () => {
			const runtime = createExtensionRuntime();
			const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);

			runner.bindCore(extensionActions, extensionContextActions);
			expect(runtime.pendingProviderRegistrations).toHaveLength(0);

			runtime.registerProvider("instant-provider", providerModelConfig);
			expect(runtime.pendingProviderRegistrations).toHaveLength(0);
			expect(modelRegistry.find("instant-provider", "instant-model")?.cost.tiers).toEqual([
				{
					inputTokensAbove: 272000,
					input: 2,
					output: 3,
					cacheRead: 0.2,
					cacheWrite: 2.5,
				},
			]);

			runtime.unregisterProvider("instant-provider");
			expect(modelRegistry.find("instant-provider", "instant-model")).toBeUndefined();
		});
	});

	describe("command context", () => {
		it("passes fork options through to the bound handler", async () => {
			const runtime = createExtensionRuntime();
			const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
			const fork = vi.fn(async () => ({ cancelled: false }));

			runner.bindCommandContext({
				waitForIdle: async () => {},
				newSession: async () => ({ cancelled: false }),
				fork,
				navigateTree: async () => ({ cancelled: false }),
				switchSession: async () => ({ cancelled: false }),
				reload: async () => {},
			});

			const commandContext = runner.createCommandContext();
			await commandContext.fork("entry-1");
			expect(fork).toHaveBeenCalledWith("entry-1", undefined);

			await commandContext.fork("entry-2", { position: "at" });
			expect(fork).toHaveBeenLastCalledWith("entry-2", { position: "at" });
		});
	});

	// #8967: event handler unsubscription must not disturb other registrations.
	describe("event subscriptions", () => {
		async function loadSubscriptionExtension(factory: ExtensionFactory) {
			const runtime = createExtensionRuntime();
			const extension = await loadExtensionFromFactory(factory, tempDir, createEventBus(), runtime);
			const runner = new ExtensionRunner([extension], runtime, tempDir, sessionManager, modelRegistry);
			return { extension, runner };
		}

		it("allows self-removal without skipping neighboring handlers", async () => {
			const calls: string[] = [];
			const { runner } = await loadSubscriptionExtension((nycode) => {
				const unsubscribe = nycode.on("agent_end", () => {
					calls.push("A");
					unsubscribe();
				});
				nycode.on("agent_end", () => {
					calls.push("B");
				});
			});

			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "B"]);

			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "B", "B"]);
		});

		it("removes duplicate registrations independently and cleans up the last handler", async () => {
			const calls: string[] = [];
			const unsubscribers: Array<() => void> = [];
			const { extension, runner } = await loadSubscriptionExtension((nycode) => {
				const shared = () => {
					calls.push("shared");
				};
				unsubscribers.push(nycode.on("agent_end", shared));
				unsubscribers.push(
					nycode.on("agent_end", () => {
						calls.push("B");
					}),
				);
				unsubscribers.push(nycode.on("agent_end", shared));
			});
			const [stopFirst, stopB, stopSecond] = unsubscribers;

			stopSecond();
			stopSecond();
			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["shared", "B"]);

			stopFirst();
			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["shared", "B", "B"]);

			stopB();
			expect(extension.handlers.has("agent_end")).toBe(false);
		});

		it("keeps removed pending handlers in the current dispatch", async () => {
			const calls: string[] = [];
			const { runner } = await loadSubscriptionExtension((nycode) => {
				nycode.on("agent_end", () => {
					calls.push("A");
					stopB();
				});
				const stopB = nycode.on("agent_end", () => {
					calls.push("B");
				});
				nycode.on("agent_end", () => {
					calls.push("C");
				});
			});

			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "B", "C"]);
			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "B", "C", "A", "C"]);
		});

		it("defers registrations made during dispatch until the next dispatch", async () => {
			const calls: string[] = [];
			const { runner } = await loadSubscriptionExtension((nycode) => {
				nycode.on("agent_end", () => {
					calls.push("A");
					nycode.on("agent_end", () => {
						calls.push("C");
					});
				});
				nycode.on("agent_end", () => {
					calls.push("B");
				});
			});

			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "B"]);
			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "B", "A", "B", "C"]);
		});

		it("uses a fresh handler list for nested dispatches", async () => {
			const calls: string[] = [];
			const { runner } = await loadSubscriptionExtension((nycode) => {
				const stopA = nycode.on("agent_end", async () => {
					calls.push("A");
					stopA();
					stopB();
					nycode.on("agent_end", () => {
						calls.push("C");
					});
					await runner.emit({ type: "agent_end", messages: [] });
				});
				const stopB = nycode.on("agent_end", () => {
					calls.push("B");
				});
			});

			await runner.emit({ type: "agent_end", messages: [] });
			expect(calls).toEqual(["A", "C", "B"]);
		});
	});

	describe("hasHandlers", () => {
		it("returns true when handlers exist for event type", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.on("tool_call", async () => undefined);
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "handler.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			expect(runner.hasHandlers("tool_call")).toBe(true);
			expect(runner.hasHandlers("agent_end")).toBe(false);
		});
	});

	describe("before_provider_headers", () => {
		it("lets a handler mutate headers in place and preserves existing headers", async () => {
			const extCode = `
				export default function(nycode) {
					nycode.on("before_provider_headers", (event) => {
						event.headers["X-Turn-Index"] = "3";
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "headers.ts"), extCode);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);

			expect(runner.hasHandlers("before_provider_headers")).toBe(true);

			const headers = await runner.emitBeforeProviderHeaders({ "User-Agent": "kimchi/1.0" });
			expect(headers["X-Turn-Index"]).toBe("3");
			expect(headers["User-Agent"]).toBe("kimchi/1.0");
		});

		it("isolates a throwing handler and still applies the others", async () => {
			const throwing = `
				export default function(nycode) {
					nycode.on("before_provider_headers", () => {
						throw new Error("header handler boom");
					});
				}
			`;
			const good = `
				export default function(nycode) {
					nycode.on("before_provider_headers", (event) => {
						event.headers["X-Good"] = "yes";
					});
				}
			`;
			fs.writeFileSync(path.join(extensionsDir, "a-throwing.ts"), throwing);
			fs.writeFileSync(path.join(extensionsDir, "b-good.ts"), good);

			const result = await discoverAndLoadExtensions([], tempDir, tempDir);
			const runner = new ExtensionRunner(result.extensions, result.runtime, tempDir, sessionManager, modelRegistry);
			const errors: Array<{ event: string; error: string }> = [];
			runner.onError((err) => errors.push(err));

			const headers = await runner.emitBeforeProviderHeaders({ "User-Agent": "x" });

			expect(headers["X-Good"]).toBe("yes");
			expect(headers["User-Agent"]).toBe("x");
			expect(errors).toHaveLength(1);
			expect(errors[0].event).toBe("before_provider_headers");
			expect(errors[0].error).toContain("header handler boom");
		});
	});
});
