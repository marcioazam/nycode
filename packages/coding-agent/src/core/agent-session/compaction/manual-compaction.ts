/**
 * Manual compaction (`/compact`, RPC, extensions): runs the extension hook and the default summary, appends the
 * compaction entry and owns the manual abort controller. Automatic compaction lives in `auto-compaction.ts`.
 */

import type { Usage } from "@nycode/ai/compat";
import { formatNoModelSelectedMessage } from "../../auth/auth-guidance.ts";
import { type CompactionResult, prepareCompaction, prepareCompactionUpTo } from "../../compaction/index.ts";
import type { SessionBeforeCompactResult } from "../../extensions/index.ts";
import type { CompactionEntry } from "../../session/session-manager.ts";
import type { SessionState } from "../state/session-state.ts";
import { estimateMessagesTokens } from "./summarization.ts";

export class ManualCompaction {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	async runManualCompaction(
		customInstructions?: string,
		targetFirstKeptEntryId?: string,
		usePrecomputed = false,
	): Promise<CompactionResult> {
		this.#s.consecutiveThrashCompactions = 0;
		await this.#s.session.abort();
		const controller = new AbortController();
		this.#s.compactionAbortController = controller;
		this.#s.dispatch.emit({ type: "compaction_start", reason: "manual" });
		let fromExtension = false;
		let cancelledByExtension = false;

		try {
			const model = this.#s.session.model;
			if (!model) {
				throw new Error(formatNoModelSelectedMessage(this.#s.modelRuntime.getAvailableSnapshot().length > 0));
			}

			const settings = this.#s.settingsManager.getCompactionSettings(model);
			const pathEntries = this.#s.sessionManager.getBranch();

			const preparation =
				targetFirstKeptEntryId !== undefined
					? prepareCompactionUpTo(pathEntries, targetFirstKeptEntryId, settings)
					: prepareCompaction(pathEntries, settings);
			if (!preparation) {
				if (targetFirstKeptEntryId !== undefined) {
					throw new Error("Nothing to compact before the selected entry");
				}
				// Check why we can't compact
				const lastEntry = pathEntries[pathEntries.length - 1];
				if (lastEntry?.type === "compaction") {
					throw new Error("Already compacted");
				}
				throw new Error("Nothing to compact (session too small)");
			}

			let extensionCompaction: CompactionResult | undefined;
			let extensionInstructions: string | undefined;

			if (this.#s.extensionRunner.hasHandlers("session_before_compact")) {
				const result = (await this.#s.extensionRunner.emit({
					type: "session_before_compact",
					preparation,
					branchEntries: pathEntries,
					customInstructions,
					reason: "manual",
					willRetry: false,
					signal: controller.signal,
				})) as SessionBeforeCompactResult | undefined;

				if (result?.cancel) {
					cancelledByExtension = true;
					throw new Error("Compaction cancelled");
				}

				if (result?.compaction) {
					extensionCompaction = result.compaction;
					fromExtension = true;
				}
				if (result?.customInstructions) {
					extensionInstructions = result.customInstructions;
				}
			}

			let summary: string;
			let firstKeptEntryId: string;
			let tokensBefore: number;
			let usage: Usage | undefined;
			let details: unknown;

			if (extensionCompaction) {
				// Extension provided compaction content
				summary = extensionCompaction.summary;
				firstKeptEntryId = extensionCompaction.firstKeptEntryId;
				tokensBefore = extensionCompaction.tokensBefore;
				usage = extensionCompaction.usage;
				details = extensionCompaction.details;
			} else {
				// Shared default summary generator, also used by automatic compaction. Only the idle path (no custom
				// instructions, no partial target) may apply the background summary.
				const mergedInstructions = this.#s.summarizer.mergeCompactionInstructions(
					customInstructions,
					extensionInstructions,
				);
				const result =
					(usePrecomputed && !mergedInstructions ? this.#s.precompute.take(this.#s.precomputeHost) : undefined) ??
					(await this.#s.summarizer.runDefaultCompaction(
						preparation,
						model,
						mergedInstructions,
						controller.signal,
						"manual",
					));
				summary = result.summary;
				firstKeptEntryId = result.firstKeptEntryId;
				tokensBefore = result.tokensBefore;
				usage = result.usage;
				details = result.details;
			}

			if (controller.signal.aborted) {
				throw new Error("Compaction cancelled");
			}

			const compactionEntryId = this.#s.sessionManager.appendCompaction(
				summary,
				firstKeptEntryId,
				tokensBefore,
				details,
				fromExtension,
				usage,
			);
			this.#s.precompute.invalidate();
			this.#s.auto.resetAutoCompactCircuitBreaker();
			this.#s.summarizer.appendPostCompactionAttachment(pathEntries);
			this.#s.transcript.refreshFinalizedContext();
			const estimatedTokensAfter = estimateMessagesTokens(this.#s.sessionManager.buildSessionProjection().messages);
			this.#s.consecutiveThrashCompactions = 0;

			// Get the saved compaction entry for the extension event
			const savedCompactionEntry = this.#s.sessionManager.getEntry(compactionEntryId) as CompactionEntry | undefined;

			if (this.#s.extensionRunner && savedCompactionEntry) {
				await this.#s.extensionRunner.emit({
					type: "session_compact",
					compactionEntry: savedCompactionEntry,
					fromExtension,
					reason: "manual",
					willRetry: false,
				});
			}

			const compactionResult: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				usage,
				details,
			};
			this.#s.autoCompactBreaker.reset();
			// compaction_end listeners may submit queued prompts, so expose idle state before notifying them.
			this.clearManualCompactionState(controller);
			this.#s.dispatch.emit({
				type: "compaction_end",
				reason: "manual",
				result: compactionResult,
				aborted: false,
				willRetry: false,
			});
			return compactionResult;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const aborted = controller.signal.aborted || cancelledByExtension;
			const errorMessage = aborted ? undefined : `Compaction failed: ${message}`;
			this.clearManualCompactionState(controller);
			this.#s.dispatch.emit({
				type: "compaction_end",
				reason: "manual",
				result: undefined,
				aborted,
				willRetry: false,
				errorMessage,
			});
			await this.#s.dispatch.emitSessionCompactFailed({
				reason: "manual",
				errorMessage,
				aborted,
				willRetry: false,
				fromExtension,
			});
			throw error;
		} finally {
			this.clearManualCompactionState(controller);
		}
	}

	/**
	 * Manually compact the session context.
	 *
	 * This is the manual entry point used by `/compact`, RPC, and extensions. It is
	 * separate from automatic threshold/overflow compaction, which enters through
	 * `checkCompaction()` and `runAutoCompaction()`. After preparation and the
	 * `session_before_compact` hook, both paths call the lower-level `compact()`
	 * function imported from `../compaction/index.ts`, unless the hook cancels or
	 * supplies a custom result.
	 *
	 * Aborts the current agent operation first. Manual compaction never retries or
	 * continues the interrupted agent turn.
	 *
	 * @param customInstructions Optional instructions for the compaction summary
	 */
	async compact(customInstructions?: string): Promise<CompactionResult> {
		return this.runManualCompaction(customInstructions);
	}

	/**
	 * Partially compact entries strictly before `firstKeptEntryId`, preserving recent
	 * messages from `firstKeptEntryId` through the current leaf without moving `leafId` backwards.
	 */
	async compactUpTo(firstKeptEntryId: string, customInstructions?: string): Promise<CompactionResult> {
		return this.runManualCompaction(customInstructions, firstKeptEntryId);
	}

	/** Clears the controller only if it is still this run's: an overlapping `compact()` may have replaced it. */
	clearManualCompactionState(controller: AbortController): void {
		if (this.#s.compactionAbortController === controller) this.#s.compactionAbortController = undefined;
		this.#s.dispatch.resolveIdleWaitIfIdle();
	}

	/**
	 * Cancel in-progress compaction (manual or auto).
	 */
	abortCompaction(): void {
		this.#s.compactionAbortController?.abort();
		this.#s.autoCompactionAbortController?.abort();
	}

	/**
	 * Cancel in-progress branch summarization.
	 */
	abortBranchSummary(): void {
		this.#s.branchSummaryAbortController?.abort();
	}
}
