import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Context,
	fauxAssistantMessage,
	fauxToolCall,
	getSystemMessageText,
	type ModelsSimpleStreamOptions,
	SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
	type TranscriptContext,
} from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelFallbackEvent } from "../../../src/core/extensions/types.ts";
import { criarTrilha } from "../../../src/extensions/diagnostics/observability/span-trail.ts";
import { criarFio } from "../../../src/extensions/diagnostics/observability/wire-observer.ts";
import { createHarness, getAssistantTexts, getMessageText, getToolResult, type Harness } from "../harness.ts";

describe("Wave 1 spine integration: model fallback, cache-safe /btw, dynamic boundary, and FileReadState", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	describe("automatic model fallback", () => {
		it("falls back on refusal stopDetails with turn scope, emits model_fallback, and restores primary model + thinking level", async () => {
			const extensionFallbackEvents: ModelFallbackEvent[] = [];
			const trilha = criarTrilha();
			const harness = await createHarness({
				models: [
					{ id: "faux-primary", reasoning: true },
					{ id: "faux-fallback", reasoning: false },
				],
				fallbackModel: "faux-fallback",
				settings: {
					retry: { enabled: false },
					fallback: { onRefusal: "turn", onOverload: true },
				},
				extensionFactories: [
					(nycode) => {
						criarFio({
							trilha,
							spansChat: new Set(),
							pai: () => undefined,
							reportarModelo: () => {},
							nycode,
						});
						nycode.on("model_fallback", (event) => {
							extensionFallbackEvents.push(event);
						});
					},
				],
			});
			harnesses.push(harness);

			harness.session.setThinkingLevel("high");
			expect(harness.session.model?.id).toBe("faux-primary");
			expect(harness.session.thinkingLevel).toBe("high");

			const seenModels: string[] = [];
			harness.setResponses([
				(_ctx, _opts, state) => {
					seenModels.push(harness.session.model?.id ?? "");
					expect(state.callCount).toBe(1);
					return {
						...fauxAssistantMessage("", {
							stopReason: "error",
							errorMessage: "Blocked by safety filter",
						}),
						rawStopReason: "refusal",
						stopDetails: { type: "refusal", category: "cyber", explanation: "Blocked by safety filter" },
					};
				},
				() => {
					seenModels.push(harness.session.model?.id ?? "");
					return fauxAssistantMessage("answered by fallback");
				},
			]);

			const modelChangesBefore = harness.sessionManager
				.getEntries()
				.filter((entry) => entry.type === "model_change").length;

			await harness.session.prompt("Explain defensive fuzzing");

			expect(seenModels).toEqual(["faux-primary", "faux-fallback"]);
			expect(harness.faux.state.callCount).toBe(2);
			expect(getAssistantTexts(harness).at(-1)).toBe("answered by fallback");

			const expectedEvent: ModelFallbackEvent = {
				type: "model_fallback",
				fromProvider: harness.models[0].provider,
				fromModel: "faux-primary",
				toProvider: harness.models[1].provider,
				toModel: "faux-fallback",
				reason: "refusal",
				scope: "turn",
				refusalCategory: "cyber",
			};
			expect(harness.eventsOfType("model_fallback")).toEqual([expectedEvent]);
			expect(extensionFallbackEvents).toEqual([expectedEvent]);
			const fallbackSpan = trilha.recentes().find((span) => span.nome === "model_fallback");
			expect(fallbackSpan?.attrs).toMatchObject({
				"nycode.fallback.from_model": "faux-primary",
				"nycode.fallback.to_model": "faux-fallback",
				"nycode.fallback.reason": "refusal",
				"nycode.fallback.scope": "turn",
				"nycode.fallback.refusal_category": "cyber",
			});
			expect(harness.eventsOfType("agent_end").map((event) => event.willRetry)).toEqual([true, false]);

			// Turn-scoped fallback restores primary model + thinking level without persisting model_change.
			expect(harness.session.model?.id).toBe("faux-primary");
			expect(harness.session.thinkingLevel).toBe("high");
			const modelChangesAfter = harness.sessionManager
				.getEntries()
				.filter((entry) => entry.type === "model_change").length;
			expect(modelChangesAfter).toBe(modelChangesBefore);
		});

		it("persists model switch on session-scoped refusal fallback and enforces max 1 fallback per turn", async () => {
			const harness = await createHarness({
				models: [
					{ id: "faux-primary", reasoning: false },
					{ id: "faux-fallback", reasoning: false },
				],
				fallbackModel: "faux-fallback",
				settings: {
					retry: { enabled: false },
					fallback: { onRefusal: "session" },
				},
			});
			harnesses.push(harness);

			// Both primary and fallback refuse -> max 1 fallback per user turn, no infinite loop.
			harness.setResponses([
				{
					...fauxAssistantMessage("", {
						stopReason: "error",
						errorMessage: "refused 1",
					}),
					rawStopReason: "refusal",
					stopDetails: { type: "refusal", category: "policy", explanation: "refused 1" },
				},
				{
					...fauxAssistantMessage("", {
						stopReason: "error",
						errorMessage: "refused 2",
					}),
					rawStopReason: "refusal",
					stopDetails: { type: "refusal", category: "policy", explanation: "refused 2" },
				},
			]);

			await harness.session.prompt("trigger refusal");

			expect(harness.faux.state.callCount).toBe(2);
			expect(harness.eventsOfType("model_fallback")).toHaveLength(1);
			expect(harness.eventsOfType("model_fallback")[0]?.scope).toBe("session");
			expect(harness.session.model?.id).toBe("faux-fallback");
			const persistedModelChanges = harness.sessionManager
				.getEntries()
				.filter((entry) => entry.type === "model_change");
			expect(persistedModelChanges.at(-1)?.modelId).toBe("faux-fallback");
		});

		it("falls back on 0-delta 529 overload when retries are exhausted and restores primary model", async () => {
			const harness = await createHarness({
				models: [
					{ id: "faux-primary", reasoning: false },
					{ id: "faux-fallback", reasoning: false },
				],
				settings: {
					retry: { enabled: false },
					fallback: { model: "faux-fallback", onOverload: true, onRefusal: "off" },
				},
			});
			harnesses.push(harness);

			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage: "HTTP 529 overloaded_error" }),
				fauxAssistantMessage("recovered on fallback"),
			]);

			await harness.session.prompt("hello");

			expect(harness.faux.state.callCount).toBe(2);
			expect(harness.eventsOfType("model_fallback")).toEqual([
				{
					type: "model_fallback",
					fromProvider: harness.models[0].provider,
					fromModel: "faux-primary",
					toProvider: harness.models[1].provider,
					toModel: "faux-fallback",
					reason: "overload",
					scope: "turn",
				},
			]);
			expect(getAssistantTexts(harness).at(-1)).toBe("recovered on fallback");
			expect(harness.session.model?.id).toBe("faux-primary");
		});
	});

	describe("cache-safe /btw and dynamic prompt boundary", () => {
		it("completeSideQuestion reuses session system prompt prefix, sets disableContinuation: true, and records btw usage", async () => {
			const harness = await createHarness({
				models: [{ id: "faux-thinking", reasoning: true }],
			});
			harnesses.push(harness);
			harness.session.agent.sessionId = harness.session.sessionId;
			harness.session.setThinkingLevel("high");

			harness.setResponses([fauxAssistantMessage("main reply"), fauxAssistantMessage("side answer")]);

			await harness.session.prompt("first main message");
			const sessionMessageCountBefore = harness.session.messages.length;
			const sessionHead = harness.session.messages[0];
			if (sessionHead?.role !== "system") throw new Error("expected leading system message");

			let capturedContext: Context | undefined;
			let capturedOptions: ModelsSimpleStreamOptions | undefined;
			const origStreamSimple = harness.session.modelRuntime.streamSimple.bind(harness.session.modelRuntime);
			harness.session.modelRuntime.streamSimple = (model, context, options) => {
				capturedContext = context;
				capturedOptions = options;
				return origStreamSimple(model, context, options);
			};

			const reply = await harness.session.completeSideQuestion("what was the main reply?");

			expect(getMessageText(reply)).toBe("side answer");
			// Session messages were NOT mutated by the side question.
			expect(harness.session.messages).toHaveLength(sessionMessageCountBefore);
			// Stream options preserve cache prefix safety and never pass toolChoice: "none" with thinking enabled.
			expect(capturedOptions?.disableContinuation).toBe(true);
			expect(capturedOptions?.sessionId).toBe(harness.session.sessionId);
			expect(capturedOptions?.reasoning).toBe("high");
			expect(capturedOptions?.toolChoice).toBeUndefined();
			// Context reuses the exact session leading system message (no duplicate systemPrompt wrapper) + side-question reminder.
			expect(capturedContext?.systemPrompt).toBeUndefined();
			expect(capturedContext?.messages[0]).toEqual(sessionHead);
			const lastSent = capturedContext?.messages.at(-1);
			expect(lastSent?.role).toBe("user");
			expect(getMessageText(lastSent)).toContain("<system-reminder>");
			expect(getMessageText(lastSent)).toContain("what was the main reply?");
			// Usage recorded as "btw" entry in SessionManager (with positive prompt cache hit from shared prefix).
			const btwUsage = harness.sessionManager
				.getEntries()
				.find((entry) => entry.type === "usage" && entry.kind === "btw");
			expect(btwUsage).toBeDefined();
			if (btwUsage?.type === "usage") {
				expect(btwUsage.usage.output).toBeGreaterThan(0);
				expect(btwUsage.usage.cacheRead).toBeGreaterThan(0);
			}
		});

		it("emits SYSTEM_PROMPT_DYNAMIC_BOUNDARY by default and moves dynamic sections to first user turn when excludeDynamicSystemPromptSections is true", async () => {
			const defaultHarness = await createHarness();
			harnesses.push(defaultHarness);
			defaultHarness.setResponses([fauxAssistantMessage("ok")]);
			await defaultHarness.session.prompt("hello");

			const defaultHead = defaultHarness.session.messages[0];
			if (defaultHead?.role !== "system") throw new Error("expected leading system message");
			expect(defaultHead.sections?.dynamic_boundary).toBe(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);
			expect(getSystemMessageText(defaultHead)).toContain(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);

			const excludedHarness = await createHarness({ excludeDynamicSystemPromptSections: true });
			harnesses.push(excludedHarness);
			const capturedRequests: TranscriptContext[] = [];
			excludedHarness.setResponses([
				(ctx) => {
					capturedRequests.push(ctx);
					return fauxAssistantMessage("turn 1");
				},
				(ctx) => {
					capturedRequests.push(ctx);
					return fauxAssistantMessage("turn 2");
				},
			]);

			await excludedHarness.session.prompt("first user turn");
			await excludedHarness.session.prompt("second user turn");

			const excludedHead = excludedHarness.session.messages[0];
			if (excludedHead?.role !== "system") throw new Error("expected leading system message");
			expect(excludedHead.sections?.dynamic_boundary).toBeUndefined();
			expect(excludedHead.sections?.cwd).toBeUndefined();
			expect(getSystemMessageText(excludedHead)).not.toContain(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);

			const userMessages = excludedHarness.session.messages.filter((message) => message.role === "user");
			expect(userMessages).toHaveLength(2);
			expect(getMessageText(userMessages[0])).toContain("<system-reminder>");
			expect(getMessageText(userMessages[0])).toContain("<cwd>");
			expect(getMessageText(userMessages[0])).toContain("first user turn");
			// Second turn does NOT re-prepend the dynamic sections reminder.
			expect(getMessageText(userMessages[1])).toBe("second user turn");
		});
	});

	describe("FileReadState read-before-edit and mtime staleness inside AgentSession", () => {
		it("enforces read-before-edit in strict mode, allows edit after read, and rejects edits after external mtime change", async () => {
			const harness = await createHarness();
			harnesses.push(harness);

			const targetPath = join(harness.tempDir, "notes.txt");
			writeFileSync(targetPath, "line one\nline two\n", "utf-8");

			// 1. Edit without prior read -> rejected in default strict mode.
			harness.setResponses([
				fauxAssistantMessage(
					[fauxToolCall("edit", { path: "notes.txt", edits: [{ oldText: "line one", newText: "LINE ONE" }] })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("edit failed as expected"),
			]);
			await harness.session.prompt("edit without reading");

			const unreadResult = getToolResult(harness, "edit");
			expect(unreadResult.isError).toBe(true);
			expect(getMessageText(unreadResult)).toContain("has not been read yet");
			expect(readFileSync(targetPath, "utf-8")).toBe("line one\nline two\n");

			// 2. Read then edit -> succeeds.
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], { stopReason: "toolUse" }),
				fauxAssistantMessage(
					[fauxToolCall("edit", { path: "notes.txt", edits: [{ oldText: "line one", newText: "LINE ONE" }] })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("edited cleanly"),
			]);
			await harness.session.prompt("read then edit");

			const editSuccess = getToolResult(harness, "edit");
			expect(editSuccess.isError).toBe(false);
			expect(readFileSync(targetPath, "utf-8")).toBe("LINE ONE\nline two\n");

			// 3. External modification bumps mtime -> next edit fails as stale.
			writeFileSync(targetPath, "LINE ONE\nexternal change\n", "utf-8");
			const futureTime = new Date(Date.now() + 5_000);
			utimesSync(targetPath, futureTime, futureTime);

			harness.setResponses([
				fauxAssistantMessage(
					[
						fauxToolCall("edit", {
							path: "notes.txt",
							edits: [{ oldText: "external change", newText: "updated" }],
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("saw stale error"),
			]);
			await harness.session.prompt("edit stale file");

			const staleResult = getToolResult(harness, "edit");
			expect(staleResult.isError).toBe(true);
			expect(getMessageText(staleResult)).toContain("modified externally");
		});

		it("allows edit without prior read when tools.edit.requireReadBeforeEdit is off", async () => {
			const harness = await createHarness({
				settings: { tools: { edit: { requireReadBeforeEdit: "off" } } },
			});
			harnesses.push(harness);

			const targetPath = join(harness.tempDir, "direct.txt");
			writeFileSync(targetPath, "hello world\n", "utf-8");

			harness.setResponses([
				fauxAssistantMessage(
					[fauxToolCall("edit", { path: "direct.txt", edits: [{ oldText: "hello", newText: "hi" }] })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("edit directly");

			const editResult = getToolResult(harness, "edit");
			expect(editResult.isError).toBe(false);
			expect(readFileSync(targetPath, "utf-8")).toBe("hi world\n");
		});
	});
});
