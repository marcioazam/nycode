import { Container } from "@nycode/tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";
import type { StatusIndicator } from "../../../../../src/modes/interactive/components/input-area/status-indicator.ts";
import type { TreeSelectorComponent } from "../../../../../src/modes/interactive/components/session-selectors/tree-selector.ts";
import { InteractiveMode } from "../../../../../src/modes/interactive/interactive-mode.ts";
import { lifecycleMethods } from "../../../../../src/modes/interactive/mode-actions/lifecycle.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { assistantMsg, userMsg } from "../../../../session-builders/session-builders.ts";

const busyMessage = "Wait for the current compaction or tree navigation to finish before navigating the session tree.";

function createTreeUI() {
	const sessionManager = SessionManager.inMemory();
	const targetId = sessionManager.appendMessage(userMsg("first"));
	sessionManager.appendMessage(assistantMsg("reply"));
	let selector: TreeSelectorComponent | undefined;
	const onEscape = vi.fn();
	const ui = {
		sessionManager,
		settingsManager: SettingsManager.inMemory(),
		session: {
			isStreaming: false,
			isCompacting: false,
			abort: vi.fn(async () => {
				ui.session.isStreaming = false;
			}),
			abortBranchSummary: vi.fn(),
			navigateTree: vi.fn(async () => {
				if (ui.session.isCompacting) throw new Error(busyMessage);
				return { cancelled: false };
			}),
		},
		defaultEditor: { onEscape },
		editor: { getText: () => "", setText: vi.fn() },
		chatContainer: new Container(),
		isInitialized: true,
		footer: { invalidate: vi.fn() },
		ui: { terminal: { rows: 24, setProgress: vi.fn() }, requestRender: vi.fn() },
		showSelector: (
			create: (done: () => void) => { component: TreeSelectorComponent; focus: TreeSelectorComponent },
		) => {
			selector = create(vi.fn()).component;
		},
		showExtensionSelector: vi.fn(async () => "No summary"),
		// Dispose newly created indicators so a failing regression cannot leak spinner timers.
		showStatusIndicator: vi.fn((indicator: StatusIndicator) => indicator.dispose()),
		clearStatusIndicator: vi.fn(),
		restoreQueuedMessagesToEditor: vi.fn(),
		renderInitialMessages: vi.fn(),
		showStatus: vi.fn(),
		showError: vi.fn(),
		flushCompactionQueue: vi.fn(async () => {}),
	};
	const showTreeSelector = Reflect.get(InteractiveMode.prototype, "showTreeSelector") as (this: typeof ui) => void;
	showTreeSelector.call(ui);

	return {
		ui,
		onEscape,
		targetId,
		async select(entryId = targetId) {
			expect(selector).toBeDefined();
			await selector!.getTreeList().onSelect!(entryId);
		},
	};
}

describe("InteractiveMode tree navigation availability", () => {
	beforeEach(() => initTheme("dark"));

	// Regression for #9178 / PR #9179: rejection must not replace the active operation's UI.
	it.each(["Summarize", "No summary"])("preserves operation UI when choosing %s while busy", async (choice) => {
		const { ui, onEscape, select } = createTreeUI();
		const originalLeafId = ui.sessionManager.getLeafId();
		ui.showExtensionSelector.mockImplementation(async () => {
			// Compaction or another navigation can start while the dialog is open.
			ui.session.isCompacting = true;
			return choice;
		});

		await select();

		expect(ui.showError).toHaveBeenCalledWith(busyMessage);
		expect(ui.showStatusIndicator).not.toHaveBeenCalled();
		expect(ui.clearStatusIndicator).not.toHaveBeenCalled();
		expect(ui.defaultEditor.onEscape).toBe(onEscape);
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
		expect(ui.session.abort).not.toHaveBeenCalled();
		expect(ui.sessionManager.getLeafId()).toBe(originalLeafId);
	});

	it("allows navigation when compaction finishes while the dialog is open", async () => {
		const { ui, targetId, select } = createTreeUI();
		ui.session.isCompacting = true;
		ui.showExtensionSelector.mockImplementation(async () => {
			ui.session.isCompacting = false;
			return "No summary";
		});

		await select();

		expect(ui.session.navigateTree).toHaveBeenCalledWith(targetId, {
			summarize: false,
			customInstructions: undefined,
		});
		expect(ui.showError).not.toHaveBeenCalled();
	});

	it("still aborts an active response before navigating", async () => {
		const { ui, select } = createTreeUI();
		ui.session.isStreaming = true;
		ui.session.navigateTree.mockImplementation(async () => {
			expect(ui.session.isStreaming).toBe(false);
			expect(ui.restoreQueuedMessagesToEditor).toHaveBeenCalledOnce();
			return { cancelled: false };
		});

		await select();

		expect(ui.session.abort).toHaveBeenCalledOnce();
		expect(ui.session.navigateTree).toHaveBeenCalledOnce();
		expect(ui.showError).not.toHaveBeenCalled();
	});

	it("rechecks availability after the response abort settles", async () => {
		const { ui, onEscape, select } = createTreeUI();
		ui.session.isStreaming = true;
		ui.showExtensionSelector.mockResolvedValue("Summarize");
		ui.session.abort.mockImplementation(async () => {
			ui.session.isStreaming = false;
			ui.session.isCompacting = true;
		});

		await select();

		expect(ui.session.abort).toHaveBeenCalledOnce();
		expect(ui.showError).toHaveBeenCalledWith(busyMessage);
		expect(ui.showStatusIndicator).not.toHaveBeenCalled();
		expect(ui.clearStatusIndicator).not.toHaveBeenCalled();
		expect(ui.defaultEditor.onEscape).toBe(onEscape);
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
	});

	// Related to #12576: a user message at the leaf moves the leaf to its parent.
	it("navigates when the selected leaf is a user message", async () => {
		const { ui, select } = createTreeUI();
		const leafId = ui.sessionManager.appendMessage(userMsg("retry me"));

		await select(leafId);

		expect(ui.showStatus).not.toHaveBeenCalledWith("Already at this point");
		expect(ui.session.navigateTree).toHaveBeenCalledWith(leafId, {
			summarize: false,
			customInstructions: undefined,
		});
	});

	it("keeps selecting an assistant message at the leaf a no-op", async () => {
		const { ui, select } = createTreeUI();

		await select(ui.sessionManager.getLeafId()!);

		expect(ui.showStatus).toHaveBeenCalledWith("Already at this point");
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
	});
});

// Esc retracts an unanswered prompt only when nothing but one empty aborted reply follows it (finding 03).
describe("InteractiveMode Esc retract guards", () => {
	const abortedReply = (content: ReturnType<typeof assistantMsg>["content"] = []) => ({
		...assistantMsg(""),
		content,
		stopReason: "aborted" as const,
	});

	function createEscUI(options: { streaming?: boolean; editor?: string; after?: (sm: SessionManager) => void }) {
		const sessionManager = SessionManager.inMemory();
		const userId = sessionManager.appendMessage(userMsg("question"));
		options.after?.(sessionManager);
		let editorText = options.editor ?? "";
		const ui = {
			sessionManager,
			session: {
				isStreaming: options.streaming ?? true,
				abort: vi.fn(async () => {}),
				navigateTree: vi.fn(async () => ({ cancelled: false, editorText: "question" })),
			},
			editor: { getText: () => editorText, setText: vi.fn((text: string) => (editorText = text)) },
			chatContainer: { clear: vi.fn() },
			renderInitialMessages: vi.fn(),
			showError: vi.fn(),
			clearAllQueues: () => ({ steering: [], followUp: [] }),
			updatePendingMessagesDisplay: vi.fn(),
		};
		const esc = async () => {
			lifecycleMethods.restoreQueuedMessagesToEditor.call(ui as never, { abort: true });
			await vi.waitFor(() => expect(ui.session.abort).toHaveBeenCalled());
			await new Promise((resolve) => setTimeout(resolve, 0));
		};
		return { ui, userId, esc, typeDuringAbort: (text: string) => (editorText = text) };
	}

	it("retracts the user message when one empty aborted reply follows it", async () => {
		const { ui, userId, esc } = createEscUI({ after: (sm) => sm.appendMessage(abortedReply()) });
		await esc();
		expect(ui.session.navigateTree).toHaveBeenCalledWith(userId, { reason: "retract" });
		expect(ui.editor.setText).toHaveBeenCalledWith("question");
		expect(ui.chatContainer.clear).toHaveBeenCalled();
	});

	it("counts thinking-only output as no answer", async () => {
		const thinking = [{ type: "thinking" as const, thinking: "hmm" }];
		const { ui, esc } = createEscUI({
			after: (sm) =>
				sm.appendMessage(abortedReply(thinking as unknown as ReturnType<typeof assistantMsg>["content"])),
		});
		await esc();
		expect(ui.session.navigateTree).toHaveBeenCalled();
	});

	it.each([
		["partial text", (sm: SessionManager) => sm.appendMessage(abortedReply(assistantMsg("par").content))],
		["a completed reply", (sm: SessionManager) => sm.appendMessage(assistantMsg("done"))],
		[
			"a tool call",
			(sm: SessionManager) =>
				sm.appendMessage(
					abortedReply([{ type: "toolCall", id: "1", name: "read", arguments: {} }] as unknown as ReturnType<
						typeof assistantMsg
					>["content"]),
				),
		],
		[
			"a bash execution after the aborted reply",
			(sm: SessionManager) => {
				sm.appendMessage(abortedReply());
				sm.appendMessage({
					role: "bashExecution",
					command: "ls",
					output: "",
					exitCode: 0,
					cancelled: false,
					truncated: false,
					timestamp: Date.now(),
				});
			},
		],
		[
			"two replies",
			(sm: SessionManager) => {
				sm.appendMessage(abortedReply());
				sm.appendMessage(abortedReply());
			},
		],
		["no reply at all", () => {}],
	])("does nothing with %s", async (_name, after) => {
		const { ui, esc } = createEscUI({ after });
		await esc();
		expect(ui.session.abort).toHaveBeenCalled();
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
		expect(ui.editor.setText).not.toHaveBeenCalled();
	});

	it("does nothing when the editor has text", async () => {
		const { ui, esc } = createEscUI({ editor: "draft", after: (sm) => sm.appendMessage(abortedReply()) });
		await esc();
		expect(ui.session.abort).toHaveBeenCalled();
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
	});

	it("does nothing when the user typed while the abort settled", async () => {
		const { ui, esc, typeDuringAbort } = createEscUI({ after: (sm) => sm.appendMessage(abortedReply()) });
		ui.session.abort.mockImplementation(async () => {
			typeDuringAbort("typed meanwhile");
		});
		await esc();
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
		expect(ui.editor.setText).not.toHaveBeenCalled();
	});

	it("only aborts when nothing is streaming (second Esc)", async () => {
		const { ui, esc } = createEscUI({ streaming: false, after: (sm) => sm.appendMessage(abortedReply()) });
		await esc();
		expect(ui.session.navigateTree).not.toHaveBeenCalled();
	});

	it("keeps the editor and shows the error when navigation fails or is cancelled", async () => {
		const failing = createEscUI({ after: (sm) => sm.appendMessage(abortedReply()) });
		failing.ui.session.navigateTree.mockRejectedValue(new Error("busy"));
		await failing.esc();
		expect(failing.ui.showError).toHaveBeenCalledWith("busy");
		expect(failing.ui.editor.setText).not.toHaveBeenCalled();

		const cancelled = createEscUI({ after: (sm) => sm.appendMessage(abortedReply()) });
		cancelled.ui.session.navigateTree.mockResolvedValue({ cancelled: true, editorText: "" });
		await cancelled.esc();
		expect(cancelled.ui.editor.setText).not.toHaveBeenCalled();
		expect(cancelled.ui.chatContainer.clear).not.toHaveBeenCalled();
	});
});
