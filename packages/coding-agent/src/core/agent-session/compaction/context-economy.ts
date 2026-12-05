/**
 * Context economy: the steps that shrink or reshape the context before a request without a summary call
 * (stepped and local microcompaction, layered folds, read supersede, tool-result shake and prune) and the
 * compaction limit and window arithmetic they share with the threshold checks.
 */

import type { AgentContext } from "@nycode/agent-core";
import { getPromptCacheTtlMs } from "@nycode/ai";
import { isContextManagementDisabledForSession } from "@nycode/ai/api/anthropic-messages";
import type { Model } from "@nycode/ai/compat";
import { writeOutputFile } from "../../../fs/output-files.ts";
import {
	applyMicrocompaction,
	buildAnthropicContextManagementConfig,
	type CompactionSettings,
	estimateProjectedContextTokens,
	estimateTokens,
	generateSummary,
	planMicrocompaction,
	resolveMicrocompactConfig,
	shouldCompact,
} from "../../compaction/index.ts";
import { archivePath, recordArchive } from "../../compaction/layered/archive.ts";
import { foldBlockText, planFold } from "../../compaction/layered/fold.ts";
import { withPreservationRules } from "../../compaction/layered/preservation.ts";
import {
	effectiveContextWindow,
	OBSERVED_CEILING_ENTRY,
	planObservedCeiling,
} from "../../compaction/observed-ceiling.ts";
import { planToolResultPrune } from "../../compaction/pruning/head-tail-prune.ts";
import {
	MICROCOMPACT_CLEARED_TEXT,
	microcompactTrigger,
	planMicrocompact,
} from "../../compaction/pruning/microcompact.ts";
import {
	findShakeTargets,
	findSupersededReads,
	SUPERSEDED_NOTICE,
	shakeNotice,
	shouldPruneReads,
	toolResultText,
} from "../../compaction/pruning/read-supersede-and-shake.ts";
import { getSessionCompactAt } from "../../compaction/triggers/session-limit.ts";
import {
	compactWhenOverLimit,
	resolveModelCompactionLimit,
	warnInvalidCompactAt,
} from "../../compaction/triggers/threshold.ts";
import { isVirtualModel } from "../../models/virtual-models.ts";
import { convertToLlm } from "../../session/messages.ts";
import type { SessionProjection } from "../../session/session-manager.ts";

import type { SessionState } from "../state/session-state.ts";

export class ContextEconomy {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/** Whether `projection`, the current session projection, exceeds the compaction threshold of `model`. */
	exceedsCompactionThreshold(model: Model<any>, projection: SessionProjection): boolean {
		if (model.contextWindow <= 0) return false;
		const settings = this.#s.settingsManager.getCompactionSettings(this.#s.session.model);
		return shouldCompact(
			estimateProjectedContextTokens(projection, this.#s.sessionManager.getBranch()).tokens,
			this.compactionWindow(
				effectiveContextWindow(this.#s.sessionManager.getBranch(), model),
				settings.reserveTokens,
			),
			settings,
		);
	}

	/** K12: remember the token count of a request the provider rejected below the model's declared window. */
	recordObservedCeiling(model: Model<any>, projection: SessionProjection): void {
		const branch = this.#s.sessionManager.getBranch();
		const data = planObservedCeiling(branch, model, estimateProjectedContextTokens(projection, branch).tokens);
		if (!data) return;
		const entry = this.#s.sessionManager.getEntry(
			this.#s.sessionManager.appendCustomEntry(OBSERVED_CEILING_ENTRY, data),
		);
		if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
	}

	/**
	 * experimental.layeredCompaction (audit finding 12): fold the oldest whole turns into one summary block through
	 * context edits once the context passes 60% of the compaction threshold, archiving the originals. Best effort: a
	 * failed summary leaves the context as it was, and the global compaction still runs at the threshold.
	 */
	async foldOldTurns(): Promise<void> {
		const model = this.#s.session.model;
		if (!model || isVirtualModel(model) || model.contextWindow <= 0 || !this.#s.experimental("layeredCompaction"))
			return;
		const settings = this.#s.settingsManager.getCompactionSettings(model);
		if (!settings.enabled) return;
		const projection = this.#s.sessionManager.buildSessionProjection();
		const plan = planFold({
			entries: projection.entries,
			contextTokens: estimateProjectedContextTokens(projection, this.#s.sessionManager.getBranch()).tokens,
			// The compaction threshold as the run applies it, the compaction limit included (context-economy F-08).
			thresholdTokens: this.compactionWindow(model.contextWindow, settings.reserveTokens) - settings.reserveTokens,
			estimate: estimateTokens,
		});
		if (plan.kind !== "fold") return;
		let summary: string;
		try {
			const request = await this.#s.summarizer.getSummarizationRequestAuth(model);
			summary = await generateSummary(
				plan.messages,
				request.model,
				undefined,
				request.apiKey,
				request.headers,
				undefined,
				withPreservationRules(undefined),
				undefined,
				request.thinkingLevel,
				this.#s.agent.streamFunction,
				request.env,
			);
		} catch {
			return; // see the doc comment: no fold this turn
		}
		const file = this.#s.sessionManager.getSessionFile();
		const outcome = recordArchive(file && archivePath(file), convertToLlm(plan.messages), plan.estimatedTokens);
		const [first, ...rest] = plan.entryIds;
		if (first === undefined) return;
		const block = foldBlockText(outcome.kind === "confirmed" ? outcome.foldId : undefined, summary);
		const editIds = [
			this.#s.sessionManager.appendContextEdit(first, { content: [{ type: "text", text: block }] }),
			...rest.map((id) => this.#s.sessionManager.appendContextEdit(id, null)),
		];
		for (const editId of editIds) {
			const entry = this.#s.sessionManager.getEntry(editId);
			if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
		}
		this.#s.transcript.refreshFinalizedContext();
	}

	/** Run client-side stepped microcompaction when enabled and cache-safe; returns true if any edits were applied. */
	runLocalMicrocompaction(): boolean {
		const compactionSettings = this.#s.settingsManager.getSettings().compaction;
		const config = resolveMicrocompactConfig(compactionSettings?.microcompact, process.env);
		if (config.mode === "off" || config.mode === "server") return false;

		const model = this.#s.models.limitsModel();
		const branchEntries = this.#s.sessionManager.getBranch();
		const projection = this.#s.sessionManager.buildSessionProjection();
		const prefixTtlMs = model ? getPromptCacheTtlMs(model, undefined) : undefined;
		const serverContextManagementActive =
			model !== undefined &&
			!isContextManagementDisabledForSession(this.#s.requestSessionId) &&
			buildAnthropicContextManagementConfig({
				api: model.api,
				microcompact: compactionSettings?.microcompact,
				contextManagement: compactionSettings?.contextManagement,
				env: process.env,
			}) !== undefined;

		const plan = planMicrocompaction(
			branchEntries,
			config,
			{
				api: model?.api,
				provider: model?.provider,
				// Pressure is measured against what compaction allows, not against a window the session never fills.
				contextWindow: model && Math.min(model.contextWindow, this.compactionLimit()),
				prefixTtlMs,
				serverContextManagementActive,
			},
			projection,
		);
		if (!plan) return false;

		const applied = applyMicrocompaction(this.#s.sessionManager, plan);
		if (applied.appliedCount > 0) {
			// Context edits change the prefix a held summary was computed from.
			this.#s.precompute.invalidate();
			for (const editId of applied.editEntryIds) {
				const entry = this.#s.sessionManager.getEntry(editId);
				if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
			}
			this.#s.transcript.refreshFinalizedContext();
			return true;
		}
		return false;
	}

	/**
	 * Finding 08: clear old tool results through context edits when the prompt cache is cold or the
	 * context is just below the compaction threshold. Runs before the request projection is built.
	 */
	microcompact(model: Model<any>): void {
		if (isVirtualModel(model) || model.contextWindow <= 0) return;
		const branch = this.#s.sessionManager.getBranch();
		const projection = this.#s.sessionManager.buildSessionProjection();
		const reserveTokens = this.#s.settingsManager.getCompactionSettings(model).reserveTokens;
		const trigger = microcompactTrigger({
			branch,
			now: Date.now(),
			cacheTtlMs: getPromptCacheTtlMs(model, undefined),
			contextTokens: estimateProjectedContextTokens(projection, branch).tokens,
			contextWindow: this.compactionWindow(model.contextWindow, reserveTokens),
			reserveTokens,
		});
		if (trigger.kind === "none") return;
		const edits = planMicrocompact(projection);
		if (edits.length === 0) return;
		this.#s.precompute.invalidate();
		for (const edit of edits) {
			const editId = this.#s.sessionManager.appendContextEdit(edit.targetId, {
				content: [{ type: "text", text: MICROCOMPACT_CLEARED_TEXT }],
			});
			const entry = this.#s.sessionManager.getEntry(editId);
			if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
		}
		this.#s.transcript.refreshFinalizedContext();
	}

	async compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		this.runLocalMicrocompaction();
		const projection = this.#s.sessionManager.buildSessionProjection();
		// A virtual selection is checked in prepareRequest, against the model the request is routed to.
		const model = this.#s.session.model;
		if (!model || isVirtualModel(model) || !this.exceedsCompactionThreshold(model, projection)) {
			return { ...context, messages: projection.messages };
		}
		const settings = this.#s.settingsManager.getCompactionSettings(this.#s.session.model);
		const effectiveWindow = this.compactionWindow(
			effectiveContextWindow(this.#s.sessionManager.getBranch(), model),
			settings.reserveTokens,
		);
		await this.#s.auto.runThresholdCompactionGate(effectiveWindow, settings);
		return { ...context, messages: this.#s.sessionManager.buildSessionProjection().messages };
	}

	/**
	 * Replace read results that a later read of the same file covers with a short notice, when that
	 * pays off against the prompt cache (audit finding 8). The raw entries stay in the session file.
	 */
	supersedeRepeatedReads(): void {
		const messages = this.#s.agent.state.messages;
		const superseded = findSupersededReads(messages);
		if (!shouldPruneReads(messages, superseded, Date.now())) return;
		let edited = false;
		for (const message of superseded) {
			const entryId = this.#s.transcript.findPersistedMessageEntryId(message);
			if (!entryId) continue;
			const editId = this.#s.sessionManager.appendContextEdit(entryId, { content: SUPERSEDED_NOTICE });
			const entry = this.#s.sessionManager.getEntry(editId);
			if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
			edited = true;
		}
		if (edited) this.#s.transcript.refreshFinalizedContext();
	}

	/**
	 * Spill old large tool results to output files and point to them (audit finding 10). Returns
	 * true when the context is back under the compaction threshold, so no summary is needed.
	 */
	async shakeLargeToolResults(model: Model<any>, settings: CompactionSettings): Promise<boolean> {
		const targets = findShakeTargets(this.#s.agent.state.messages, settings.keepRecentTokens);
		let edited = false;
		for (const message of targets) {
			const entryId = this.#s.transcript.findPersistedMessageEntryId(message);
			if (!entryId) continue;
			const path = await writeOutputFile("nycode-shake", ".txt", toolResultText(message));
			const notice = shakeNotice(estimateTokens(message), path);
			const entry = this.#s.sessionManager.getEntry(
				this.#s.sessionManager.appendContextEdit(entryId, { content: notice }),
			);
			if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
			edited = true;
		}
		if (!edited) return false;
		this.#s.transcript.refreshFinalizedContext();
		return !this.exceedsCompactionThreshold(model, this.#s.sessionManager.buildSessionProjection());
	}

	/** Absolute compaction limit in tokens for the session model: the `/contexto` override, else settings and env. */
	compactionLimit(): number {
		return (
			getSessionCompactAt() ??
			resolveModelCompactionLimit(
				this.#s.models.limitsModel(),
				this.#s.settingsManager.getNycodeSettings().compaction.maxContextTokens,
				this.#s.settingsManager.getSettings().compaction,
				process.env,
			)
		);
	}

	/**
	 * The window the native threshold (`window - reserve`) is measured against, capped so the threshold never lies
	 * past the compaction limit: the limit also holds between the turns of one run (context-economy audit F-08).
	 */
	compactionWindow(contextWindow: number, reserveTokens: number): number {
		if (this.#s.limitOutOfReach) return contextWindow;
		return Math.min(contextWindow, this.compactionLimit() + reserveTokens);
	}

	async compactAtThreshold(aborted: boolean): Promise<void> {
		const limit = this.compactionLimit();
		warnInvalidCompactAt(process.env, limit);
		await compactWhenOverLimit({
			aborted,
			isCompacting: this.#s.session.isCompacting,
			contextWindow: this.#s.models.limitsModel()?.contextWindow,
			getTokens: () => this.#s.session.getContextUsage()?.tokens,
			limit,
			getContext: () => this.#s.extensionRunner.createContext(),
			compact: () => this.#s.session.compact(),
		});
	}

	/**
	 * Replace old large tool results with their head and tail (context edits). Returns true when the
	 * context is under the compaction threshold afterwards, so no summary is needed.
	 */
	pruneOldToolResults(model: Model<any>): boolean {
		const settings = this.#s.settingsManager.getCompactionSettings(model);
		const edits = planToolResultPrune(this.#s.sessionManager.buildSessionProjection(), settings.keepRecentTokens);
		if (edits.length === 0) return false;
		for (const edit of edits) {
			const entry = this.#s.sessionManager.getEntry(
				this.#s.sessionManager.appendContextEdit(edit.targetId, { content: edit.content }),
			);
			if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
		}
		this.#s.transcript.refreshFinalizedContext();
		return !this.exceedsCompactionThreshold(model, this.#s.sessionManager.buildSessionProjection());
	}
}
