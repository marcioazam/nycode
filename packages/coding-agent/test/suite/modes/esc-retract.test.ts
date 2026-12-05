import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lifecycleMethods } from "../../../src/modes/interactive/mode-actions/lifecycle.ts";
import { createHarness, getUserTexts, type Harness } from "../harness.ts";

// Esc while the model has not answered: the unanswered prompt leaves the next request's context
// (docs/audits/opencode-vs-nycode, finding 03). Real AgentSession and faux provider; a stand-in for the TUI.
describe("Esc retracts a prompt the model never answered", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	async function setup(editorText = "", tools: AgentTool[] = []) {
		const harness = await createHarness({ tools });
		harnesses.push(harness);
		const editor = {
			text: editorText,
			getText() {
				return this.text;
			},
			setText: vi.fn((text: string) => {
				editor.text = text;
			}),
		};
		const mode = {
			session: harness.session,
			sessionManager: harness.sessionManager,
			editor,
			chatContainer: { clear: vi.fn() },
			renderInitialMessages: vi.fn(),
			showError: vi.fn(),
			clearAllQueues: () => ({ steering: [], followUp: [] }),
			updatePendingMessagesDisplay: vi.fn(),
		};
		const esc = () => lifecycleMethods.restoreQueuedMessagesToEditor.call(mode as never, { abort: true });
		// The retract runs after an awaited abort; a macrotask lets it finish.
		const settle = async () => {
			await vi.waitFor(() => expect(harness.session.isStreaming).toBe(false));
			await new Promise((resolve) => setTimeout(resolve, 10));
		};
		return { harness, mode, editor, esc, settle };
	}

	/** The conversation roles without the system prompt entry. */
	const roles = (harness: Harness) => harness.session.messages.map((m) => m.role).filter((r) => r !== "system");

	/** The messages the model receives on the next prompt. */
	async function nextContext(harness: Harness): Promise<Array<{ role: string }>> {
		let seen: Array<{ role: string }> = [];
		harness.setResponses([
			(context) => {
				seen = context.messages;
				return fauxAssistantMessage("second answer");
			},
		]);
		await harness.session.prompt("second");
		return seen;
	}

	it("before the first token: removes the pair, puts the text back, and the next request omits both", async () => {
		const { harness, mode, editor, esc, settle } = await setup();
		harness.allowPrefixBreak("retracting a prompt removes it from the history");
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		harness.setResponses([
			async () => {
				started.resolve();
				await gate.promise;
				return fauxAssistantMessage("never seen");
			},
		]);
		const run = harness.session.prompt("first question");
		await started.promise;

		esc();
		gate.resolve();
		await run;
		await settle();

		expect(editor.setText).toHaveBeenCalledWith("first question");
		expect(mode.chatContainer.clear).toHaveBeenCalled();
		expect(roles(harness)).toEqual([]);

		const context = await nextContext(harness);
		expect(context.map((m) => m.role).filter((r) => r !== "system")).toEqual(["user"]);
		expect(getUserTexts(harness)).toEqual(["second"]);
		// The pair stays in the file, on a dead branch /tree can still reach.
		const kept = harness.sessionManager.getEntries().filter((e) => e.type === "message" && e.message.role === "user");
		expect(kept).toHaveLength(2);
	});

	it("after partial text: changes nothing", async () => {
		const { harness, editor, esc, settle } = await setup();
		harness.setResponses([fauxAssistantMessage("partial answer ".repeat(60))]);
		let aborted = false;
		harness.session.subscribe((event) => {
			if (!aborted && event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				aborted = true;
				esc();
			}
		});
		await harness.session.prompt("question");
		await settle();

		expect(aborted).toBe(true);
		expect(editor.setText).not.toHaveBeenCalled();
		expect(roles(harness)).toEqual(["user", "assistant"]);
	});

	it("after a tool call: changes nothing", async () => {
		const release = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const waitTool: AgentTool = {
			name: "wait",
			label: "Wait",
			description: "Wait for release",
			parameters: Type.Object({}),
			execute: async () => {
				started.resolve();
				await release.promise;
				return { content: [{ type: "text", text: "released" }], details: {} };
			},
		};
		const { harness, editor, esc, settle } = await setup("", [waitTool]);
		harness.setResponses([fauxAssistantMessage([fauxToolCall("wait", {})], { stopReason: "toolUse" })]);
		const run = harness.session.prompt("use the tool");
		await started.promise;

		esc();
		release.resolve();
		await run;
		await settle();

		expect(editor.setText).not.toHaveBeenCalled();
		expect(roles(harness)[0]).toBe("user");
		expect(roles(harness)).toContain("toolResult");
	});

	it("with text in the editor: only aborts", async () => {
		const { harness, editor, esc, settle } = await setup("a draft I am typing");
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		harness.setResponses([
			async () => {
				started.resolve();
				await gate.promise;
				return fauxAssistantMessage("never seen");
			},
		]);
		const run = harness.session.prompt("first question");
		await started.promise;

		esc();
		gate.resolve();
		await run;
		await settle();

		expect(editor.setText).not.toHaveBeenCalled();
		expect(editor.text).toBe("a draft I am typing");
		expect(roles(harness)).toEqual(["user", "assistant"]);
	});
});
