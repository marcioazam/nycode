/**
 * AgentSession - Core abstraction for agent lifecycle and session management.
 *
 * This class is shared between all run modes (interactive, print, rpc).
 * It encapsulates:
 * - Agent state access
 * - Event subscription with automatic session persistence
 * - Model and thinking level management
 * - Compaction (manual and auto)
 * - Bash execution
 * - Session switching and branching
 *
 * Modes use this class and add their own I/O layer on top.
 */

import {
	type Agent,
	type AgentContext,
	type AgentEvent,
	type AgentMessage,
	type AgentState,
	DEFAULT_OUTPUT_CONTINUATIONS,
	type ThinkingLevel,
} from "@nycode/agent-core";
import type { AssistantMessage, ImageContent, Model, TextContent } from "@nycode/ai/compat";
import type { RpcContextUsageBreakdown } from "../../modes/rpc/rpc-types.ts";
import type { CompactionResult, IdleCompactionController } from "../compaction/index.ts";
import type { CompactionPrecompute } from "../compaction/triggers/precompute.ts";
import type { BashResult } from "../exec/bash-executor.ts";
import type {
	ContextUsage,
	ExtensionRunner,
	InputSource,
	ReplacedSessionContext,
	ToolDefinition,
	ToolInfo,
} from "../extensions/index.ts";
import type { ModelRuntime } from "../models/model-runtime.ts";
import { findLatestResponse, isVirtualModel } from "../models/virtual-models.ts";
import type { RequestFingerprintPair } from "../prompt-cache/cache-stats.ts";
import type { CacheWarmingStatus } from "../prompt-cache/cache-warmer.ts";
import type { PromptTemplate } from "../prompts/prompt-templates.ts";
import { buildSystemPrompt } from "../prompts/system-prompt.ts";
import type { ResourceLoader } from "../resources/resource-loader/types.ts";
import type { CustomMessage } from "../session/messages.ts";
import type { BranchSummaryEntry, SessionManager } from "../session/session-manager.ts";
import type { CacheWarmingMode, SettingsManager } from "../settings/settings-manager.ts";
import { chainMaxTurnsSummary } from "../subagent/max-turns-request.ts";
import type { BashOperations } from "../tools/shell/bash.ts";
import type {
	AgentSessionConfig,
	AgentSessionEventListener,
	ExtensionBindings,
	ModelCycleResult,
	ModelMutationOptions,
	PromptOptions,
	QueuedInputDisposition,
	SessionStats,
} from "./agent-session-types.ts";
import { SessionState } from "./state/session-state.ts";

export { resolveTreeNavigationTarget, type TreeNavigationTarget } from "./user-actions/tree-navigation.ts";

export class AgentSession {
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	readonly settingsManager: SettingsManager;
	readonly #s: SessionState;

	constructor(config: AgentSessionConfig) {
		this.agent = config.agent;
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this.#s = new SessionState(this, config, {
			runAutoCompaction: (reason, willRetry, contextWindowOverride) =>
				contextWindowOverride === undefined
					? this._runAutoCompaction(reason, willRetry)
					: this._runAutoCompaction(reason, willRetry, contextWindowOverride),
			checkCompaction: (assistantMessage, skipAbortedCheck) =>
				skipAbortedCheck === undefined
					? this._checkCompaction(assistantMessage)
					: this._checkCompaction(assistantMessage, skipAbortedCheck),
			emitExtensionEvent: (event) => this._emitExtensionEvent(event),
		});
		const s = this.#s;
		const { cacheWarmer } = s;
		if (cacheWarmer) {
			cacheWarmer.onWarmed = (entry) => s.dispatch.emit({ type: "entry_appended", entry });
			cacheWarmer.onIdleStopped = () => s.idleCompaction.onCacheWarmerIdleStopped();
		}
		if (s.maxBudgetUsd !== undefined) {
			s.previousMaxBudgetEnv = process.env.NYCODE_MAX_BUDGET_USD;
			s.managedMaxBudgetEnv = true;
			s.run.syncRemainingBudgetEnv();
		}

		// Always subscribe to agent events for internal handling
		// (session persistence, extensions, auto-compaction, retry logic)
		s.unsubscribeAgent = this.agent.subscribe(s.dispatch.handleAgentEvent);
		s.unsubscribeWritesLost = this.sessionManager.onWritesLost((event) => s.dispatch.emit(event));
		s.toolHooks.installAgentToolHooks();
		// Read once per session like the other loop options; unset keeps the loop's NYCODE_OUTPUT_TOKEN_CONTINUE default.
		if (s.experimental("outputTokenContinue")) this.agent.maxOutputTokenContinuations = DEFAULT_OUTPUT_CONTINUATIONS;
		s.hooks.installAgentNextTurnRefresh();
		s.hooks.installAgentRequestProjection();
		if (s.maxTurnsSummary && this.agent.prepareRequest) {
			this.agent.prepareRequest = chainMaxTurnsSummary(this.agent.prepareRequest, s.maxTurnsSummary);
		}
		s.hooks.installAgentBoundaryHooks();
		s.loadout.installHiddenDeclarationsProjection();
		s.loadout.installAgentForcedPromptProjection();

		s.extHost.buildRuntime({
			activeToolNames: s.initialActiveToolNames,
			includeAllExtensionTools: true,
		});
		if (s.usesDefaultTools) s.tools.restoreToolsFromTranscript(s.defaultToolModifiers);
	}

	get modelRuntime(): ModelRuntime {
		return this.#s.modelRuntime;
	}

	/** Full agent state */
	get state(): AgentState {
		return this.agent.state;
	}

	/** Fingerprints of the last two session requests (empty before the first request). */
	get requestFingerprintPair(): RequestFingerprintPair {
		return this.#s.requestFingerprints?.snapshot() ?? {};
	}

	/** Current cache-warming state and the policy inputs that produced it. */
	get cacheWarmingStatus(): CacheWarmingStatus | undefined {
		return this.#s.cacheWarmer?.status;
	}

	/** Persist the cache-warming mode and immediately reconcile active warming. */
	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.settingsManager.setCacheWarmingMode(mode);
		this.#s.cacheWarmer?.onModeChanged();
	}

	/** Current model (may be undefined if not yet selected) */
	get model(): Model<any> | undefined {
		const model = this.agent.state.model;
		// The agent keeps a placeholder model ("unknown") when no model was resolved, e.g. a resumed session whose
		// model is gone; callers and the send guards treat that as no model.
		// Tests also clear the state model to undefined.
		return model?.provider === "unknown" && model.api === "unknown" ? undefined : model;
	}

	/** Current thinking level */
	get thinkingLevel(): ThinkingLevel {
		return this.agent.state.thinkingLevel;
	}

	/** Under a virtual selection, the physical model and thinking level of the latest successful response. */
	get routedModel(): { model: Model<any>; thinkingLevel?: ThinkingLevel } | undefined {
		if (!this.model || !isVirtualModel(this.model)) return undefined;
		const latest = findLatestResponse(this.agent.state.messages);
		const model = latest && this.#s.modelRuntime.getPhysicalModel(latest.provider, latest.model);
		return model && { model, thinkingLevel: latest?.thinkingLevel };
	}

	/** Whether the session is currently processing an agent run or post-run continuation. */
	get isStreaming(): boolean {
		return this.#s.activeRunToken !== undefined;
	}

	/** Whether the session has no active agent run, compaction, branch summary, retry, or queued continuation. */
	get isIdle(): boolean {
		return this.#s.activeRunToken === undefined && !this.isCompacting;
	}

	/** Current effective system prompt, including changes not yet sent to the model. */
	get systemPrompt(): string {
		return buildSystemPrompt(this.#s.runSystemPromptOptions ?? this.#s.baseSystemPromptOptions);
	}

	/** Current retry attempt (0 if not retrying) */
	get retryAttempt(): number {
		return this.#s.retryAttempt;
	}

	/** Whether compaction or branch summarization is currently running */
	get isCompacting(): boolean {
		return (
			this.#s.autoCompactionAbortController !== undefined ||
			this.#s.compactionAbortController !== undefined ||
			this.#s.branchSummaryAbortController !== undefined
		);
	}

	/** All messages including custom types like BashExecutionMessage */
	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	/** Current steering mode */
	get steeringMode(): "all" | "one-at-a-time" {
		return this.agent.steeringMode;
	}

	/** Current follow-up mode */
	get followUpMode(): "all" | "one-at-a-time" {
		return this.agent.followUpMode;
	}

	/** Current session file path, or undefined if sessions are disabled */
	get sessionFile(): string | undefined {
		return this.sessionManager.getSessionFile();
	}

	/** Current session ID */
	get sessionId(): string {
		return this.sessionManager.getSessionId();
	}

	/** Current session display name, if set */
	get sessionName(): string | undefined {
		return this.sessionManager.getSessionName();
	}

	/** Scoped models for cycling (from --models flag) */
	get scopedModels(): ReadonlyArray<{ model: Model<any>; thinkingLevel?: ThinkingLevel }> {
		return this.#s.scopedModels;
	}

	/** Update scoped models for cycling */
	setScopedModels(scopedModels: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>): void {
		this.#s.scopedModels = scopedModels;
	}

	/** File-based prompt templates */
	get promptTemplates(): ReadonlyArray<PromptTemplate> {
		return this.#s.resourceLoader.getPrompts().prompts;
	}

	/** Number of pending messages (includes both steering and follow-up) */
	get pendingMessageCount(): number {
		return this.#s.steeringMessages.length + this.#s.followUpMessages.length;
	}

	/** Get pending steering messages (read-only) */
	getSteeringMessages(): readonly string[] {
		return this.#s.steeringMessages;
	}

	/** Get pending follow-up messages (read-only) */
	getFollowUpMessages(): readonly string[] {
		return this.#s.followUpMessages;
	}

	get resourceLoader(): ResourceLoader {
		return this.#s.resourceLoader;
	}

	/**
	 * Toggle auto-compaction setting.
	 */
	setAutoCompactionEnabled(enabled: boolean): void {
		this.settingsManager.setCompactionEnabled(enabled);
	}

	/** Whether auto-compaction is enabled */
	get autoCompactionEnabled(): boolean {
		return this.settingsManager.getCompactionEnabled();
	}

	/** Whether auto-retry is currently in progress */
	get isRetrying(): boolean {
		return this.#s.retryAbortController !== undefined;
	}

	/** Whether auto-retry is enabled */
	get autoRetryEnabled(): boolean {
		return this.settingsManager.getRetryEnabled();
	}

	/**
	 * Toggle auto-retry setting.
	 */
	setAutoRetryEnabled(enabled: boolean): void {
		this.settingsManager.setRetryEnabled(enabled);
	}

	/** Whether a bash command is currently running */
	get isBashRunning(): boolean {
		return this.#s.bashAbortControllers.size > 0;
	}

	/** Whether there are pending bash messages waiting to be flushed */
	get hasPendingBashMessages(): boolean {
		return this.#s.pendingBashMessages.length > 0;
	}

	/**
	 * Set a display name for the current session.
	 */
	setSessionName(name: string, options?: { source?: "auto" | "user" }): void {
		this.sessionManager.appendSessionInfo(name, { source: options?.source ?? "user" });
		const event = { type: "session_info_changed", name: this.sessionManager.getSessionName() } as const;
		this.#s.dispatch.emit(event);
		void this.#s.extensionRunner.emit(event);
	}

	/**
	 * Check if extensions have handlers for a specific event type.
	 */
	hasExtensionHandlers(eventType: string): boolean {
		return this.#s.extensionRunner.hasHandlers(eventType);
	}

	/**
	 * Get the extension runner (for setting UI context and error handlers).
	 */
	get extensionRunner(): ExtensionRunner {
		return this.#s.extensionRunner;
	}

	/** Subscribe to agent events. */
	subscribe(listener: AgentSessionEventListener): () => void {
		return this.#s.dispatch.subscribe(listener);
	}

	/** Remove all listeners and disconnect from agent. */
	dispose(): void {
		this.#s.lifecycle.dispose();
	}

	/** Refresh the public finalized transcript from the canonical session projection. */
	refreshContext(): void {
		this.#s.transcript.refreshContext();
	}

	/** Get the names of currently active tools, which are the tools declared to the model. */
	getActiveToolNames(): string[] {
		return this.#s.tools.getActiveToolNames();
	}

	/** Get the names of the tools that tools can call through `ctx.executeTool()`. */
	getCallableToolNames(): string[] {
		return this.#s.tools.getCallableToolNames();
	}

	/** Get all configured tools with name, description, parameter schema, prompt guidelines, and source metadata. */
	getAllTools(): ToolInfo[] {
		return this.#s.tools.getAllTools();
	}

	getToolDefinition(name: string): ToolDefinition | undefined {
		return this.#s.tools.getToolDefinition(name);
	}

	/** Set active tools by name. */
	setActiveToolsByName(toolNames: string[]): void {
		this.#s.tools.setActiveToolsByName(toolNames);
	}

	/** Complete a cache-safe side question (e.g. */
	async completeSideQuestion(question: string, options?: { signal?: AbortSignal }): Promise<AssistantMessage> {
		return this.#s.models.completeSideQuestion(question, options);
	}

	/** Send a prompt to the agent. */
	async prompt(text: string, options?: PromptOptions): Promise<void> {
		return this.#s.input.prompt(text, options);
	}

	/** Queue a steering message while the agent is running. */
	async steer(
		text: string,
		images?: ImageContent[],
		options?: { source?: InputSource },
	): Promise<QueuedInputDisposition> {
		return this.#s.input.steer(text, images, options);
	}

	/** Queue a follow-up message to be processed after the agent finishes. */
	async followUp(
		text: string,
		images?: ImageContent[],
		options?: { source?: InputSource },
	): Promise<QueuedInputDisposition> {
		return this.#s.input.followUp(text, images, options);
	}

	/** Send a custom message to the session. */
	async sendCustomMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): Promise<void> {
		return this.#s.input.sendCustomMessage(message, options);
	}

	/** Send a user message to the agent. */
	async sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
	): Promise<void> {
		return this.#s.input.sendUserMessage(content, options);
	}

	/** Clear all queued messages and return them. */
	clearQueue(): { steering: string[]; followUp: string[] } {
		return this.#s.input.clearQueue();
	}

	/** Abort current operation and wait for agent to become idle. */
	async abort(): Promise<void> {
		return this.#s.run.abort();
	}

	async waitForIdle(): Promise<void> {
		return this.#s.dispatch.waitForIdle();
	}

	/** Set model directly. */
	async setModel(model: Model<any>, options: ModelMutationOptions = {}): Promise<void> {
		return this.#s.models.setModel(model, options);
	}

	/** Cycle to next/previous model. */
	async cycleModel(
		direction: "forward" | "backward" = "forward",
		options: ModelMutationOptions = {},
	): Promise<ModelCycleResult | undefined> {
		return this.#s.models.cycleModel(direction, options);
	}

	/** Set thinking level. */
	setThinkingLevel(level: ThinkingLevel, options: ModelMutationOptions = {}): void {
		this.#s.models.setThinkingLevel(level, options);
	}

	/** Cycle to next thinking level. */
	cycleThinkingLevel(options: ModelMutationOptions = {}): ThinkingLevel | undefined {
		return this.#s.models.cycleThinkingLevel(options);
	}

	/** Get available thinking levels for current model. */
	getAvailableThinkingLevels(): ThinkingLevel[] {
		return this.#s.models.getAvailableThinkingLevels();
	}

	/** Check if current model supports thinking/reasoning. */
	supportsThinking(): boolean {
		return this.#s.models.supportsThinking();
	}

	/** Set steering message mode. */
	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.#s.input.setSteeringMode(mode);
	}

	/** Set follow-up message mode. */
	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.#s.input.setFollowUpMode(mode);
	}

	/** Manually compact the session context. */
	async compact(customInstructions?: string): Promise<CompactionResult> {
		return this.#s.manual.compact(customInstructions);
	}

	/** Partially compact entries strictly before `firstKeptEntryId`, preserving recent messages from `firstKeptEntryId` through the current leaf without moving `leafId` backwards. */
	async compactUpTo(firstKeptEntryId: string, customInstructions?: string): Promise<CompactionResult> {
		return this.#s.manual.compactUpTo(firstKeptEntryId, customInstructions);
	}

	/** Cancel in-progress compaction (manual or auto). */
	abortCompaction(): void {
		this.#s.manual.abortCompaction();
	}

	/** Cancel in-progress branch summarization. */
	abortBranchSummary(): void {
		this.#s.manual.abortBranchSummary();
	}

	async bindExtensions(bindings: ExtensionBindings): Promise<void> {
		return this.#s.extHost.bindExtensions(bindings);
	}

	async reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void> {
		return this.#s.extHost.reload(options);
	}

	/** Cancel in-progress retry. */
	abortRetry(): void {
		this.#s.recovery.abortRetry();
	}

	/** Execute a bash command. */
	async gateUserBashCall(command: string): Promise<{ block: true; reason?: string } | undefined> {
		return this.#s.bash.gateUserBashCall(command);
	}

	async executeBash(
		command: string,
		onChunk?: (chunk: string) => void,
		options?: { excludeFromContext?: boolean; id?: string; operations?: BashOperations },
	): Promise<BashResult> {
		return this.#s.bash.executeBash(command, onChunk, options);
	}

	/** Record a bash execution result in session history. */
	recordBashResult(command: string, result: BashResult, options?: { excludeFromContext?: boolean }): void {
		this.#s.bash.recordBashResult(command, result, options);
	}

	/** Cancel running bash command. */
	abortBash(): void {
		this.#s.bash.abortBash();
	}

	/** Navigate to a different node in the session tree. */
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
		return this.#s.tree.navigateTree(targetId, options);
	}

	/** Get all user messages from session for fork selector. */
	getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
		return this.#s.tree.getUserMessagesForForking();
	}

	/** Get session statistics. */
	getSessionStats(): SessionStats {
		return this.#s.reporting.getSessionStats();
	}

	getContextUsage(): ContextUsage | undefined {
		return this.#s.reporting.getContextUsage();
	}

	getContextUsageBreakdown(): RpcContextUsageBreakdown | undefined {
		return this.#s.reporting.getContextUsageBreakdown();
	}

	/** Export session to HTML. */
	async exportToHtml(outputPath?: string, options: { themeName?: string } = {}): Promise<string> {
		return this.#s.reporting.exportToHtml(outputPath, options);
	}

	/** Export the current session branch to a JSONL file. */
	exportToJsonl(outputPath?: string): string {
		return this.#s.reporting.exportToJsonl(outputPath);
	}

	/** Ask the current model to describe what went wrong in this session for a bug report. */
	async summarizeForBugReport(options: { hint?: string; signal: AbortSignal }): Promise<string> {
		return this.#s.reporting.summarizeForBugReport(options);
	}

	/** Get text content of the last assistant reply. */
	getLastAssistantText(): string | undefined {
		return this.#s.reporting.getLastAssistantText();
	}

	createReplacedSessionContext(): ReplacedSessionContext {
		return this.#s.extHost.createReplacedSessionContext();
	}

	// Internal entry points that tests and `modes/interactive/send-now/queues.ts` reach through a cast. They are
	// prototype members (not own properties), so the session object keeps only its three public fields.

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private get _steeringMessages(): string[] {
		return this.#s.steeringMessages;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private set _steeringMessages(messages: string[]) {
		this.#s.steeringMessages = messages;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private get _followUpMessages(): string[] {
		return this.#s.followUpMessages;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private set _followUpMessages(messages: string[]) {
		this.#s.followUpMessages = messages;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private get _extensionRunner(): ExtensionRunner {
		return this.#s.extensionRunner;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private set _extensionRunner(runner: ExtensionRunner) {
		this.#s.extensionRunner = runner;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private get _precompute(): CompactionPrecompute {
		return this.#s.precompute;
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private get _idleCompaction(): IdleCompactionController {
		return this.#s.idleCompaction;
	}

	private _checkCompaction(assistantMessage: AssistantMessage, skipAbortedCheck = true): Promise<boolean> {
		return this.#s.auto.checkCompaction(assistantMessage, skipAbortedCheck);
	}

	private _runAutoCompaction(
		reason: "overflow" | "threshold",
		willRetry: boolean,
		contextWindowOverride?: number,
	): Promise<boolean> {
		return this.#s.auto.runAutoCompaction(reason, willRetry, contextWindowOverride);
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private _compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		return this.#s.economy.compactBeforeNextAssistantResponse(context);
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private _emitAgentSettled(runToken: number): Promise<void> {
		return this.#s.dispatch.emitAgentSettled(runToken);
	}

	private _emitExtensionEvent(event: AgentEvent): Promise<void> {
		return this.#s.dispatch.emitExtensionEvent(event);
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private _emitQueueUpdate(): void {
		this.#s.dispatch.emitQueueUpdate();
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private _handleAgentEvent(event: AgentEvent): Promise<void> {
		return this.#s.dispatch.handleAgentEvent(event);
	}

	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: reached through a cast by tests and send-now/queues.ts
	private _rebuildSystemPrompt(toolNames: string[]): void {
		this.#s.loadout.rebuildSystemPrompt(toolNames);
	}
}
