/**
 * Session tree navigation: moves the leaf inside the same session file, optionally summarizing the abandoned
 * branch, and lists user messages for the fork selector.
 */

import { contentText } from "@nycode/ai";
import type { Usage } from "@nycode/ai/compat";
import { collectEntriesForBranchSummary, generateBranchSummary } from "../../compaction/index.ts";
import type { SessionBeforeTreeResult, TreePreparation } from "../../extensions/index.ts";
import type { BranchSummaryEntry, SessionEntry } from "../../session/session-manager.ts";

import type { SessionState } from "../state/session-state.ts";

/** Where the leaf moves when the tree is navigated to an entry. */
export interface TreeNavigationTarget {
	/** New leaf, or null for the root */
	newLeafId: string | null;
	/** Text of a selected user or custom message, put back in the editor */
	editorText?: string;
}

/**
 * Resolve where the leaf moves when navigating the tree to an entry. A user or custom message
 * moves the leaf to its parent and returns its text for the editor; any other entry becomes the leaf.
 */
export function resolveTreeNavigationTarget(entry: SessionEntry): TreeNavigationTarget {
	if (entry.type === "message" && entry.message.role === "user") {
		return { newLeafId: entry.parentId, editorText: contentText(entry.message.content, "") };
	}
	if (entry.type === "custom_message") {
		return { newLeafId: entry.parentId, editorText: contentText(entry.content, "") };
	}
	return { newLeafId: entry.id };
}

export class TreeNavigation {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Navigate to a different node in the session tree.
	 * Unlike fork() which creates a new session file, this stays in the same file.
	 *
	 * @param targetId The entry ID to navigate to
	 * @param options.summarize Whether user wants to summarize abandoned branch
	 * @param options.customInstructions Custom instructions for summarizer
	 * @param options.replaceInstructions If true, customInstructions replaces the default prompt
	 * @param options.label Label to attach to the branch summary entry
	 * @param options.reason "retract" when Esc drops an unanswered prompt (passed to session_before_tree handlers)
	 * @returns Result with editorText (if user message) and cancelled status
	 */
	async navigateTree(
		targetId: string,
		options: {
			summarize?: boolean;
			customInstructions?: string;
			replaceInstructions?: boolean;
			label?: string;
			reason?: "retract";
		} = {},
	): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean; summaryEntry?: BranchSummaryEntry }> {
		if (this.#s.session.isStreaming || this.#s.promptPreflightCount > 0) {
			throw new Error("Wait for the current response to finish before navigating the session tree.");
		}
		if (this.#s.session.isCompacting) {
			throw new Error(
				"Wait for the current compaction or tree navigation to finish before navigating the session tree.",
			);
		}

		const oldLeafId = this.#s.sessionManager.getLeafId();
		const targetEntry = this.#s.sessionManager.getEntry(targetId);
		if (!targetEntry) {
			throw new Error(`Entry ${targetId} not found`);
		}
		const { newLeafId, editorText } = resolveTreeNavigationTarget(targetEntry);

		// No-op only when the selected entry is the leaf and stays the leaf. A user or custom message at the
		// leaf moves it to the parent; one whose parent is the leaf still returns its text for the editor.
		if (targetId === oldLeafId && newLeafId === targetId) {
			return { cancelled: false };
		}
		this.#s.autoCompactBreaker.reset();
		this.#s.consecutiveThrashCompactions = 0;

		// Model required for summarization
		if (options.summarize && !this.#s.session.model) {
			throw new Error("No model available for summarization");
		}

		// Collect entries to summarize (from old leaf to the common ancestor with the new leaf). A selected
		// user or custom message leaves the context too, so it is summarized with the rest of the branch.
		const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
			this.#s.sessionManager,
			oldLeafId,
			newLeafId,
		);

		// Prepare event data - mutable so extensions can override
		let customInstructions = options.customInstructions;
		let replaceInstructions = options.replaceInstructions;
		let label = options.label;

		const preparation: TreePreparation = {
			targetId,
			oldLeafId,
			commonAncestorId,
			entriesToSummarize,
			userWantsSummary: options.summarize ?? false,
			customInstructions,
			replaceInstructions,
			label,
			reason: options.reason,
		};

		// Set up abort controller for summarization
		const abortController = new AbortController();
		this.#s.branchSummaryAbortController = abortController;

		try {
			let extensionSummary: { summary: string; details?: unknown; usage?: Usage } | undefined;
			let fromExtension = false;

			// Emit session_before_tree event
			if (this.#s.extensionRunner.hasHandlers("session_before_tree")) {
				const result = (await this.#s.extensionRunner.emit({
					type: "session_before_tree",
					preparation,
					signal: abortController.signal,
				})) as SessionBeforeTreeResult | undefined;

				if (result?.cancel) {
					return { cancelled: true };
				}

				if (result?.summary && options.summarize) {
					extensionSummary = result.summary;
					fromExtension = true;
				}

				// Allow extensions to override instructions and label
				if (result?.customInstructions !== undefined) {
					customInstructions = result.customInstructions;
				}
				if (result?.replaceInstructions !== undefined) {
					replaceInstructions = result.replaceInstructions;
				}
				if (result?.label !== undefined) {
					label = result.label;
				}
			}

			// Run default summarizer if needed
			let summaryText: string | undefined;
			let summaryDetails: unknown;
			let summaryUsage: Usage | undefined;
			if (options.summarize && entriesToSummarize.length > 0 && !extensionSummary) {
				const signal = abortController.signal;
				// An extension hook above may have cleared the model since the check at the top.
				const summaryModel = this.#s.session.model;
				if (!summaryModel) throw new Error("No model available for summarization");
				const branchSummarySettings = this.#s.settingsManager.getBranchSummarySettings();
				const result = await generateBranchSummary(entriesToSummarize, {
					...(await this.#s.summarizer.getSummarizationRequestAuth(summaryModel, signal)),
					signal,
					customInstructions,
					replaceInstructions,
					reserveTokens: branchSummarySettings.reserveTokens,
					streamFn: this.#s.agent.streamFunction,
					retry: this.#s.settingsManager.getRetrySettings(),
					callbacks: this.#s.summarizer.summarizationRetryCallbacks({ source: "branchSummary" }),
				});
				if (result.aborted) {
					return { cancelled: true, aborted: true };
				}
				if (result.error) {
					throw new Error(result.error);
				}
				summaryText = result.summary;
				summaryUsage = result.usage;
				summaryDetails = {
					readFiles: result.readFiles || [],
					modifiedFiles: result.modifiedFiles || [],
				};
			} else if (extensionSummary) {
				summaryText = extensionSummary.summary;
				summaryDetails = extensionSummary.details;
				summaryUsage = extensionSummary.usage;
			}

			// Switch leaf (with or without summary)
			// Summary is attached at the navigation target position (newLeafId), not the old branch
			let summaryEntry: BranchSummaryEntry | undefined;
			if (summaryText) {
				// Create summary at target position (can be null for root)
				const summaryId = this.#s.sessionManager.branchWithSummary(
					newLeafId,
					summaryText,
					summaryDetails,
					fromExtension,
					summaryUsage,
				);
				summaryEntry = this.#s.sessionManager.getEntry(summaryId) as BranchSummaryEntry;

				// Attach label to the summary entry
				if (label) {
					this.#s.sessionManager.appendLabelChange(summaryId, label);
				}
			} else if (newLeafId === null) {
				// No summary, navigating to root - reset leaf
				this.#s.sessionManager.resetLeaf();
			} else {
				// No summary, navigating to non-root
				this.#s.sessionManager.branch(newLeafId);
			}

			// Attach label to target entry when not summarizing (no summary entry to label)
			if (label && !summaryText) {
				this.#s.sessionManager.appendLabelChange(targetId, label);
			}

			// Update finalized context from the canonical session projection.
			this.#s.transcript.refreshFinalizedContext();
			this.#s.tools.restoreToolsFromTranscript();
			this.#s.idleCompaction.onSessionSwitch();
			this.#s.precompute.onSessionSwitch();

			// The selected context is installed; session_tree handlers may now prompt or navigate again.
			this.#s.branchSummaryAbortController = undefined;
			await this.#s.extensionRunner.emit({
				type: "session_tree",
				newLeafId: this.#s.sessionManager.getLeafId(),
				oldLeafId,
				summaryEntry,
				fromExtension: summaryText ? fromExtension : undefined,
			});

			// Emit to custom tools

			return { editorText, cancelled: false, summaryEntry };
		} finally {
			// A navigation started from session_tree owns the controller now; do not clear it.
			if (this.#s.branchSummaryAbortController === abortController) {
				this.#s.branchSummaryAbortController = undefined;
			}
			this.#s.dispatch.resolveIdleWaitIfIdle();
		}
	}

	/**
	 * Get all user messages from session for fork selector.
	 */
	getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
		const entries = this.#s.sessionManager.getEntries();
		const result: Array<{ entryId: string; text: string }> = [];

		for (const entry of entries) {
			if (entry.type !== "message") continue;
			if (entry.message.role !== "user") continue;

			const text = contentText(entry.message.content, "");
			if (text) {
				result.push({ entryId: entry.id, text });
			}
		}

		return result;
	}
}
