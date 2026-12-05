/**
 * Summary requests for compaction: request auth (including virtual model routing), the default and cache-reuse
 * summary paths, the post-compaction attachment and the retry callbacks shared with branch summaries.
 */

import type { AgentMessage, StreamFn, ThinkingLevel } from "@nycode/agent-core";
import { contentText } from "@nycode/ai";
import {
	type AuthResult,
	type Model,
	type ProviderHeaders,
	type RetryCallbacks,
	streamSimple,
	type Usage,
} from "@nycode/ai/compat";
import { activeGoalCondition } from "../../../extensions/_shared/goal/active-goal.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../../auth/auth-guidance.ts";
import {
	buildPostCompactionAttachment,
	type CompactionDetails,
	type CompactionPreparation,
	type CompactionResult,
	compact,
	estimateTokens,
	extractCompactInstructions,
	POST_COMPACT_CUSTOM_TYPE,
	type PostCompactSkillInput,
	type PostCompactTodoItem,
	prepareCompaction,
} from "../../compaction/index.ts";
import { archiveNote, archivePath, recordArchive } from "../../compaction/layered/archive.ts";
import { withPreservationRules } from "../../compaction/layered/preservation.ts";
import {
	CacheReuseSummaryError,
	compactWithCacheReuse,
	compactWithTrimRetry,
	isCompactCacheReuseEnabled,
	isCompactPtlRetryEnabled,
} from "../../compaction/summary/summary-recovery.ts";
import type { ModelRuntime } from "../../models/model-runtime.ts";
import { isVirtualModel } from "../../models/virtual-models.ts";
import { convertToLlm } from "../../session/messages.ts";
import type { SessionEntry } from "../../session/session-manager.ts";
import { combineUsage } from "../../session/usage-totals.ts";
import { parseSkillBlock } from "../prompting/skill-block.ts";

import type { SessionState } from "../state/session-state.ts";

/**
 * Stream functions that resolve auth through a given ModelRuntime themselves, such as the one
 * createAgentSession installs. Summaries sent through them must not pass pre-resolved credentials:
 * the runtime would take them as an explicit API key instead of the stored OAuth login (#11520).
 */
const runtimeStreamFunctions = new WeakMap<StreamFn, ModelRuntime>();

/** Mark `streamFn` as resolving auth through `modelRuntime` on its own. */
export function markRuntimeStreamFunction(streamFn: StreamFn, modelRuntime: ModelRuntime): void {
	runtimeStreamFunctions.set(streamFn, modelRuntime);
}

function withoutDeletedHeaders(headers: ProviderHeaders | undefined): Record<string, string> | undefined {
	return headers
		? Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== null))
		: undefined;
}

export function estimateMessagesTokens(messages: AgentMessage[]): number {
	let tokens = 0;
	for (const message of messages) {
		tokens += estimateTokens(message);
	}
	return tokens;
}

export class Summarization {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	async getRequiredRequestAuth(
		model: Model<any>,
		signal?: AbortSignal,
	): Promise<{
		model: Model<any>;
		apiKey?: string;
		headers?: Record<string, string>;
		env?: Record<string, string>;
	}> {
		let result: AuthResult | undefined;
		try {
			result = await this.#s.modelRuntime.getAuth(model, { signal });
		} catch (error) {
			const cause = error instanceof Error ? error.cause : undefined;
			if (cause instanceof Error && cause.message === "authHeader requires a resolved API key") {
				throw new Error(formatNoApiKeyFoundMessage(model.provider));
			}
			throw error;
		}
		if (result && (result.auth.apiKey || result.auth.headers)) {
			const requestModel = result.auth.baseUrl ? { ...model, baseUrl: result.auth.baseUrl } : model;
			return {
				model: requestModel,
				apiKey: result.auth.apiKey,
				headers: withoutDeletedHeaders(result.auth.headers),
				env: result.env,
			};
		}

		const isOAuth = this.#s.modelRuntime.isUsingOAuth(model.provider);
		if (isOAuth) {
			throw new Error(
				`Authentication failed for "${model.provider}". ` +
					`Credentials may have expired or network is unavailable. ` +
					`Run '/login ${model.provider}' to re-authenticate.`,
			);
		}
		throw new Error(formatNoApiKeyFoundMessage(model.provider));
	}

	async getSummarizationRequestAuth(
		selectedModel: Model<any>,
		signal?: AbortSignal,
	): Promise<{
		model: Model<any>;
		apiKey?: string;
		headers?: Record<string, string>;
		env?: Record<string, string>;
		thinkingLevel: ThinkingLevel;
	}> {
		// Route a virtual model first: summaries size their input and output from the model they get.
		const { model, thinkingLevel } = isVirtualModel(selectedModel)
			? await this.#s.modelRuntime.resolveModel(selectedModel, convertToLlm(this.#s.session.messages), {
					reason: "direct",
					thinkingLevel: this.#s.session.thinkingLevel,
					signal,
				})
			: { model: selectedModel, thinkingLevel: this.#s.session.thinkingLevel };
		if (this.#s.agent.streamFunction === streamSimple) {
			return { ...(await this.getRequiredRequestAuth(model, signal)), thinkingLevel };
		}
		if (runtimeStreamFunctions.get(this.#s.agent.streamFunction) === this.#s.modelRuntime) {
			return { model, thinkingLevel };
		}

		try {
			const result = await this.#s.modelRuntime.getAuth(model, { signal });
			if (!result) return { model, thinkingLevel };
			const requestModel = result.auth.baseUrl ? { ...model, baseUrl: result.auth.baseUrl } : model;
			return {
				model: requestModel,
				apiKey: result.auth.apiKey,
				headers: withoutDeletedHeaders(result.auth.headers),
				env: result.env,
				thinkingLevel,
			};
		} catch (error) {
			if (signal?.aborted) throw error;
			return { model, thinkingLevel };
		}
	}

	/** Generate Nycode's built-in compaction summary for manual and automatic compaction. */
	async runDefaultCompaction(
		preparation: CompactionPreparation,
		model: Model<any>,
		customInstructions: string | undefined,
		signal: AbortSignal,
		reason: "manual" | "threshold" | "overflow",
	): Promise<CompactionResult> {
		// experimental.layeredCompaction (audit findings 12 and 19): archive what is summarized, add the preservation
		// rules, and end the summary with the archive's outcome so a later recovery knows what it can rely on.
		if (!this.#s.experimental("layeredCompaction"))
			return this.summarizeForCompaction(preparation, model, customInstructions, signal, reason);
		const sessionFile = this.#s.sessionManager.getSessionFile();
		const archived = convertToLlm([...preparation.messagesToSummarize, ...preparation.turnPrefixMessages]);
		const outcome = recordArchive(sessionFile && archivePath(sessionFile), archived, preparation.tokensBefore);
		const rules = withPreservationRules(customInstructions);
		const result = await this.summarizeForCompaction(preparation, model, rules, signal, reason);
		return { ...result, summary: `${result.summary}\n\n${archiveNote(outcome)}` };
	}

	/** The summary of a compaction, from the cached prefix when that is on and possible, else as text. */
	async summarizeForCompaction(
		preparation: CompactionPreparation,
		model: Model<any>,
		customInstructions: string | undefined,
		signal: AbortSignal,
		reason: "manual" | "threshold" | "overflow",
	): Promise<CompactionResult> {
		// Resolve the request only when Nycode summarizes itself: routing may call models or fail.
		const request = await this.getSummarizationRequestAuth(model, signal);
		const retry = this.#s.settingsManager.getRetrySettings();
		const callbacks = this.summarizationRetryCallbacks({ source: "compaction", reason });
		// Finding 22: reuse the session's cached prefix when the context still fits and the request
		// model is the session model (a virtual selection may route elsewhere). Falls back to text.
		let fallback: { reason: string; usage: Usage } | undefined;
		if (isCompactCacheReuseEnabled() && reason !== "overflow" && !isVirtualModel(model)) {
			try {
				let messages = this.#s.sessionManager.buildSessionProjection().messages;
				if (this.#s.agent.transformContext) messages = await this.#s.agent.transformContext(messages, signal);
				const sessionRequest = { ...request, sessionId: this.#s.agent.sessionId };
				return await compactWithCacheReuse(
					preparation,
					convertToLlm(messages),
					sessionRequest,
					customInstructions,
					signal,
					this.#s.agent.streamFunction,
					retry,
					callbacks,
				);
			} catch (error) {
				// Fall back only where the textual request can do better (see CacheReuseSummaryError).
				if (signal.aborted || !(error instanceof CacheReuseSummaryError)) throw error;
				// The fallback stays, but not silently: the reason and the tokens of the lost attempt are kept (F-09).
				fallback = {
					reason: error.message,
					usage: error.usage,
				};
			}
		}
		const summarize = (current: CompactionPreparation) =>
			compact(
				current,
				request.model,
				request.apiKey,
				request.headers,
				customInstructions,
				signal,
				request.thinkingLevel,
				this.#s.agent.streamFunction,
				request.env,
				retry,
				callbacks,
				undefined, // sessionId
			);
		const result = await (isCompactPtlRetryEnabled()
			? compactWithTrimRetry(preparation, summarize)
			: summarize(preparation));
		if (!fallback) return result;
		return {
			...result,
			usage: result.usage ? combineUsage(fallback.usage, result.usage) : result.usage,
			details: { ...(result.details as CompactionDetails), cacheReuseFallback: fallback.reason },
		};
	}

	/** Merge caller custom instructions, PreCompact hook output, and `## Compact Instructions` sections. */
	mergeCompactionInstructions(
		callerInstructions: string | undefined,
		extensionInstructions: string | undefined,
	): string | undefined {
		const parts: string[] = [];
		const add = (value: string | undefined): void => {
			const trimmed = value?.trim();
			if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
		};
		add(extractCompactInstructions(this.#s.resourceLoader.getAgentsFiles().agentsFiles));
		add(extensionInstructions);
		add(callerInstructions);
		return parts.length > 0 ? parts.join("\n\n") : undefined;
	}

	/** Append a hidden post-compaction context attachment with recent files, active skills, and active todos. */
	appendPostCompactionAttachment(entriesBeforeCompact: readonly SessionEntry[]): void {
		const activeSkills: PostCompactSkillInput[] = [];
		for (let i = 0; i < entriesBeforeCompact.length; i++) {
			const entry = entriesBeforeCompact[i];
			if (entry.type !== "message" || entry.message.role !== "user") continue;
			const parsed = parseSkillBlock(contentText(entry.message.content, ""));
			if (parsed) {
				activeSkills.push({
					name: parsed.name,
					content: parsed.content,
					invokedAt: entry.message.timestamp ?? i,
				});
			}
		}

		const activeTodos: PostCompactTodoItem[] = [];
		const latestTodoEntry = entriesBeforeCompact.findLast(
			(entry) => entry.type === "custom" && entry.customType === "nycode:todo",
		);
		if (
			latestTodoEntry &&
			latestTodoEntry.type === "custom" &&
			latestTodoEntry.data &&
			typeof latestTodoEntry.data === "object"
		) {
			const rawTodos = (latestTodoEntry.data as { todos?: unknown }).todos;
			if (Array.isArray(rawTodos)) {
				for (const item of rawTodos) {
					if (!item || typeof item !== "object") continue;
					const record = item as { id?: unknown; text?: unknown; content?: unknown; status?: unknown };
					const content =
						typeof record.text === "string"
							? record.text
							: typeof record.content === "string"
								? record.content
								: undefined;
					const status = typeof record.status === "string" ? record.status : undefined;
					if (content && status && status !== "completed" && status !== "cancelled") {
						activeTodos.push({
							...(record.id !== undefined ? { id: String(record.id) } : {}),
							content,
							status,
						});
					}
				}
			}
		}

		const activeGoal = activeGoalCondition(entriesBeforeCompact);
		const attachment = buildPostCompactionAttachment({
			entriesBeforeCompact,
			cwd: this.#s.cwd,
			...(activeGoal ? { activeGoal } : {}),
			...(activeSkills.length > 0 ? { activeSkills } : {}),
			...(activeTodos.length > 0 ? { activeTodos } : {}),
		});
		if (!attachment.content) return;

		const entryId = this.#s.sessionManager.appendCustomMessageEntry(
			POST_COMPACT_CUSTOM_TYPE,
			attachment.content,
			false,
		);
		const entry = this.#s.sessionManager.getEntry(entryId);
		if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
	}

	/** The cache-reuse summary of the current branch for `precompute`; never touches the UI or the transcript. */
	async precomputeSummary(signal: AbortSignal): Promise<CompactionResult> {
		const model = this.#s.session.model;
		if (!model) throw new Error(formatNoModelSelectedMessage(this.#s.modelRuntime.getAvailableSnapshot().length > 0));
		const preparation = prepareCompaction(
			this.#s.sessionManager.getBranch(),
			this.#s.settingsManager.getCompactionSettings(model),
		);
		if (!preparation) throw new Error("Nothing to compact");
		const request = await this.getSummarizationRequestAuth(model, signal);
		let messages = this.#s.sessionManager.buildSessionProjection().messages;
		if (this.#s.agent.transformContext) messages = await this.#s.agent.transformContext(messages, signal);
		return compactWithCacheReuse(
			preparation,
			convertToLlm(messages),
			{ ...request, sessionId: this.#s.agent.sessionId },
			undefined,
			signal,
			this.#s.agent.streamFunction,
			this.#s.settingsManager.getRetrySettings(),
		);
	}

	/**
	 * Retry policy + callbacks shared by compaction and branch-summary summarization calls.
	 * Uses the same `settings.retry` budget/backoff as agent-turn retries so a single transient
	 * stream drop no longer fails the whole operation. `source` carries the context
	 * the TUI needs to render the retry and recreate the underlying indicator.
	 */
	summarizationRetryCallbacks(
		source: { source: "branchSummary" } | { source: "compaction"; reason: "manual" | "threshold" | "overflow" },
	): RetryCallbacks {
		return {
			onRetryScheduled: (attempt, maxAttempts, delayMs, errorMessage) => {
				this.#s.dispatch.emit({
					type: "summarization_retry_scheduled",
					attempt,
					maxAttempts,
					delayMs,
					errorMessage,
				});
			},
			onRetryAttemptStart: () => {
				this.#s.dispatch.emit({
					type: "summarization_retry_attempt_start",
					...source,
				});
			},
			onRetryFinished: () => {
				this.#s.dispatch.emit({ type: "summarization_retry_finished" });
			},
		};
	}
}
