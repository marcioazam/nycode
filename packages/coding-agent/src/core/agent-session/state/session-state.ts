/** State shared by the collaborators of one `AgentSession`, plus the seams that route calls back through the session. */

import type { Agent, AgentEvent, AgentMessage, AgentTool, ThinkingLevel } from "@nycode/agent-core";
import type { AssistantMessage, Model } from "@nycode/ai/compat";
import type { CompactUpToHandler } from "../../../extensions/_shared/seams/rewind-files.ts";
import { IdleCompactionController } from "../../compaction/index.ts";
import { AutoCompactBreaker } from "../../compaction/triggers/auto-compact-breaker.ts";
import { CompactionPrecompute } from "../../compaction/triggers/precompute.ts";
import { createPrecomputeHost } from "../../compaction/triggers/precompute-host.ts";
import type {
	AgentActivityOutcome,
	ExtensionCommandContextActions,
	ExtensionErrorListener,
	ExtensionMode,
	ExtensionRunner,
	ExtensionUIContext,
	SessionStartEvent,
	ShutdownHandler,
	ToolDefinition,
} from "../../extensions/index.ts";
import { createToolNameMatcher } from "../../mcp/mcp-servers.ts";
import type { ModelRuntime } from "../../models/model-runtime.ts";
import { SessionApprovals } from "../../permissions/saved.ts";
import type { RequestFingerprintTracker } from "../../prompt-cache/cache-stats.ts";
import type { CacheWarmer } from "../../prompt-cache/cache-warmer.ts";
import type { NormalizedBuildSystemPromptOptions } from "../../prompts/system-prompt.ts";
import type { ResourceLoader } from "../../resources/resource-loader/types.ts";
import type { SourceInfo } from "../../resources/source-info.ts";
import type { SandboxRuntime } from "../../sandbox/runtime.ts";
import type { BashExecutionMessage, CustomMessage } from "../../session/messages.ts";
import type { SessionManager } from "../../session/session-manager.ts";
import type { SettingsManager } from "../../settings/settings-manager.ts";
import { type ExperimentalFeature, experimentalEnabled } from "../../settings/settings-nycode.ts";
import { createMaxTurnsSummary, type MaxTurnsSummary } from "../../subagent/max-turns-summary.ts";
import { FileReadState } from "../../tools/index.ts";
import type { AgentSession } from "../agent-session.ts";
import type { AgentSessionConfig, AgentSessionEventListener } from "../agent-session-types.ts";
import { AutoCompaction } from "../compaction/auto-compaction.ts";
import { ContextEconomy } from "../compaction/context-economy.ts";
import { ManualCompaction } from "../compaction/manual-compaction.ts";
import { Summarization } from "../compaction/summarization.ts";
import { Boundaries } from "../events/boundaries.ts";
import { EventDispatch } from "../events/event-dispatch.ts";
import { TranscriptSync } from "../events/transcript-sync.ts";
import { ExtensionHost } from "../extensions/extension-host.ts";
import { ModelSelection } from "../models/model-selection.ts";
import { AgentHooks } from "../prompting/agent-hooks.ts";
import { PromptInput } from "../prompting/prompt-input.ts";
import { PromptLoadout } from "../prompting/prompt-loadout.ts";
import { Recovery } from "../run/recovery.ts";
import { RunLifecycle } from "../run/run-lifecycle.ts";
import { ToolCallHooks } from "../tools/tool-call-hooks.ts";
import { ToolRegistry } from "../tools/tool-registry.ts";
import type { NestedToolCallRunner } from "../turn/nested-tool-calls.ts";
import { ToolLoopGuard } from "../turn/turn-guards.ts";
import { SessionReporting } from "../user-actions/session-reporting.ts";
import { TreeNavigation } from "../user-actions/tree-navigation.ts";
import { UserBash } from "../user-actions/user-bash.ts";
import { SessionLifecycle } from "./session-lifecycle.ts";

export interface ToolDefinitionEntry {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
}

/**
 * Calls that tests replace on the session (`vi.spyOn(session, "_runAutoCompaction")`) and that internal code must
 * still reach through the session, so the replacement is honored.
 */
export interface SessionSeams {
	runAutoCompaction(
		reason: "overflow" | "threshold",
		willRetry: boolean,
		contextWindowOverride?: number,
	): Promise<boolean>;
	checkCompaction(assistantMessage: AssistantMessage, skipAbortedCheck?: boolean): Promise<boolean>;
	emitExtensionEvent(event: AgentEvent): Promise<void>;
}

/**
 * Mutable state shared by the collaborators of one `AgentSession`. Internal: it is not exported from the package,
 * and the session keeps it in a `#` field, so none of it is visible on the session object.
 */
export class SessionState {
	readonly session: AgentSession;
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	readonly settingsManager: SettingsManager;
	readonly seams: SessionSeams;
	readonly idleCompaction: IdleCompactionController;
	/** "Allow for this session" rules of the permission prompt: in memory, this session only, cleared on dispose. */
	readonly sessionApprovals = new SessionApprovals();
	readonly precomputeHost: ReturnType<typeof createPrecomputeHost>;

	scopedModels: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;
	// Event subscription state
	unsubscribeAgent?: (() => void) | undefined;
	unsubscribeWritesLost?: (() => void) | undefined;
	eventListeners: AgentSessionEventListener[] = [];
	activeRunToken: number | undefined;
	nextRunToken = 0;
	promptPreflightCount = 0;
	readonly promptPreflightAbortControllers = new Set<AbortController>();
	agentRunAbortRequested = false;
	idleWaitPromise: Promise<void> | undefined;
	resolveIdleWait: (() => void) | undefined;
	/** Tracks pending steering messages for UI display. Removed when delivered. */
	steeringMessages: string[] = [];
	/** Tracks pending follow-up messages for UI display. Removed when delivered. */
	followUpMessages: string[] = [];
	/** Queued user messages whose images are normalized when they are delivered. */
	queuedMessagesWithImages = new WeakSet<AgentMessage>();
	/** Messages queued to be included with the next user prompt as context ("asides"). */
	pendingNextTurnMessages: CustomMessage[] = [];
	/** Context-only custom messages queued during a run, flushed once the current turn's tool results are in. */
	pendingCustomMessages: CustomMessage[] = [];
	// Compaction state
	compactionAbortController: AbortController | undefined = undefined;
	autoCompactionAbortController: AbortController | undefined = undefined;
	overflowRecoveryAttempted = false;
	consecutiveAutoCompactFailures = 0;
	/**
	 * A compaction left the context still above the compaction limit (a small limit, or one large kept result):
	 * the limit then stops applying between turns, so it cannot compact on every turn. The window threshold and the
	 * check on settle remain. Cleared by the next context measured at or below the limit.
	 */
	limitOutOfReach = false;
	/** An automatic compaction ran and no context has been measured since. */
	limitReachPending = false;
	autoCompactCircuitBreakerWarned = false;
	/** Background summary held for the next threshold compaction (experimental.compactPrecompute). */
	readonly precompute = new CompactionPrecompute();
	/** Subagent max-turns summary step; only a child the parent asked for it has one. */
	readonly maxTurnsSummary: MaxTurnsSummary | undefined = createMaxTurnsSummary();
	idleReapTimer: ReturnType<typeof setTimeout> | undefined;
	compactUpToHandler: CompactUpToHandler | undefined;
	// Eval-gated turn guards (turn-guards.ts); each acts only when its experimental setting is on.
	emptyResponseRetries = 0;
	imageOffloadAttempted = false;
	readonly toolLoopGuard = new ToolLoopGuard();
	readonly autoCompactBreaker = new AutoCompactBreaker();
	consecutiveThrashCompactions = 0;
	/** Assistant turns completed in this child session for graceful `NYCODE_SUBAGENT_MAX_TURNS` wrap-up. */
	subagentAssistantTurns = 0;
	subagentWrapUpPending = false;
	subagentWrapUpArmed = false;
	// Branch summarization state
	branchSummaryAbortController: AbortController | undefined = undefined;
	// Retry state
	retryAbortController: AbortController | undefined = undefined;
	retryAttempt = 0;
	emptyCompletionRetried = false;
	signedReasoningResetAttempted = false;
	/**
	 * Failed response that the next request repeats, set by auto-retry and overflow recovery. The
	 * retry is routed with it as `failed`, since the context no longer contains it.
	 */
	failedResponse: AssistantMessage | undefined;
	// Bash execution state
	readonly bashAbortControllers = new Set<AbortController>();
	pendingBashMessages: BashExecutionMessage[] = [];
	// Extension system
	extensionRunner!: ExtensionRunner;
	turnIndex = 0;
	readonly entryIdsByMessage = new WeakMap<object, string>();
	readonly boundaryDispatchedMessages = new WeakSet<object>();
	lastAssistantMessage: AssistantMessage | undefined;
	lastActivityOutcome: AgentActivityOutcome = "completed";
	isBeforeSettle = false;
	abortDuringBeforeSettle = false;
	isEmittingAgentSettled = false;
	readonly deferredSettledActions: Array<() => Promise<void>> = [];
	resourceLoader: ResourceLoader;
	customTools: ToolDefinition[];
	baseToolDefinitions: Map<string, ToolDefinition> = new Map();
	cwd: string;
	extensionRunnerRef?: { current?: ExtensionRunner } | undefined;
	initialActiveToolNames?: string[] | undefined;
	/**
	 * Tools of the restored or reloaded loadout that are not registered yet, such as tools of MCP
	 * servers that are still connecting. They are activated when they are registered, and dropped when
	 * `setActiveToolsByName()` deactivates a tool of that loadout or the next agent run starts.
	 */
	pendingToolNames = new Set<string>();
	/** The restored or reloaded loadout that `pendingToolNames` belongs to. */
	restoredToolNames = new Set<string>();
	usesDefaultTools: boolean;
	defaultToolModifiers: string[];
	/** Matches the `--tools` entries: tool names or patterns. */
	allowedTools?: ((name: string) => boolean) | undefined;
	/**
	 * Whether the allowlist filters MCP tools: it is empty (`--no-tools`) or names an MCP tool
	 * (`mcp__*`). Otherwise it keeps MCP tools registered for codemode and tool_search.
	 */
	allowlistFiltersMcp = false;
	excludedTools?: ((name: string) => boolean) | undefined;
	baseToolsOverride?: Record<string, AgentTool> | undefined;
	sessionStartEvent: SessionStartEvent;
	extensionUIContext?: ExtensionUIContext | undefined;
	extensionMode: ExtensionMode = "print";
	extensionCommandContextActions?: ExtensionCommandContextActions | undefined;
	extensionAbortHandler?: (() => void) | undefined;
	extensionShutdownHandler?: ShutdownHandler | undefined;
	extensionErrorListener?: ExtensionErrorListener | undefined;
	extensionErrorUnsubscriber?: (() => void) | undefined;
	// Set by bindExtensions(): reload() restarts extensions only if the host started them.
	extensionsBound = false;
	modelRuntime: ModelRuntime;
	requestFingerprints?: RequestFingerprintTracker | undefined;
	cacheWarmer?:
		| (Pick<CacheWarmer, "cancel" | "status" | "onAgentSettled" | "onModeChanged" | "onWarmed"> &
				Partial<Pick<CacheWarmer, "onIdleStopped" | "isIdleCompactionEligible">>)
		| undefined;
	// Tool registry for extension getTools/setTools
	toolRegistry: Map<string, AgentTool> = new Map();
	/** Created on the first `ctx.executeTool()` call. */
	nestedToolCalls: NestedToolCallRunner | undefined;
	/** Declared tools whose declarations requests leave out, from `prepareLoadout` hooks. */
	hiddenDeclarations: ReadonlySet<string> = new Set();
	toolDefinitions: Map<string, ToolDefinitionEntry> = new Map();
	toolPromptSnippets: Map<string, string> = new Map();
	toolPromptGuidelines: Map<string, string[]> = new Map();
	baseSystemPromptOptions!: NormalizedBuildSystemPromptOptions;
	/** Prompt options after before_agent_start mutations for the active run. */
	runSystemPromptOptions?: NormalizedBuildSystemPromptOptions | undefined;
	maxBudgetUsd?: number | undefined;
	maxTurns?: number | undefined;
	runTurnsExecuted = 0;
	runLimitExceeded?: string | undefined;
	previousMaxBudgetEnv?: string | undefined;
	managedMaxBudgetEnv = false;
	readonly fileReadState = new FileReadState();
	fallbackModelPattern?: string | undefined;
	excludeDynamicSystemPromptSections: boolean;
	fallbackUsedThisRun = false;
	turnScopedFallbackRestore?: { model: Model<any>; thinkingLevel: ThinkingLevel } | undefined;
	sandboxRuntime?: SandboxRuntime | undefined;

	readonly economy: ContextEconomy = new ContextEconomy(this);
	readonly summarizer: Summarization = new Summarization(this);
	readonly manual: ManualCompaction = new ManualCompaction(this);
	readonly auto: AutoCompaction = new AutoCompaction(this);
	readonly dispatch: EventDispatch = new EventDispatch(this);
	readonly boundaries: Boundaries = new Boundaries(this);
	readonly transcript: TranscriptSync = new TranscriptSync(this);
	readonly toolHooks: ToolCallHooks = new ToolCallHooks(this);
	readonly tools: ToolRegistry = new ToolRegistry(this);
	readonly extHost: ExtensionHost = new ExtensionHost(this);
	readonly loadout: PromptLoadout = new PromptLoadout(this);
	readonly hooks: AgentHooks = new AgentHooks(this);
	readonly input: PromptInput = new PromptInput(this);
	readonly run: RunLifecycle = new RunLifecycle(this);
	readonly recovery: Recovery = new Recovery(this);
	readonly models: ModelSelection = new ModelSelection(this);
	readonly bash: UserBash = new UserBash(this);
	readonly tree: TreeNavigation = new TreeNavigation(this);
	readonly reporting: SessionReporting = new SessionReporting(this);
	readonly lifecycle: SessionLifecycle = new SessionLifecycle(this);

	constructor(session: AgentSession, config: AgentSessionConfig, seams: SessionSeams) {
		this.session = session;
		this.seams = seams;
		this.agent = config.agent;
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this.scopedModels = config.scopedModels ?? [];
		this.resourceLoader = config.resourceLoader;
		this.customTools = config.customTools ?? [];
		this.cwd = config.cwd;
		this.modelRuntime = config.modelRuntime;
		this.cacheWarmer = config.cacheWarmer;
		this.requestFingerprints = config.requestFingerprints;
		this.precomputeHost = createPrecomputeHost({
			isEnabled: () => this.experimental("compactPrecompute"),
			isCompacting: () => this.session.isCompacting,
			model: () => this.session.model,
			contextWindow: () => {
				const model = this.models.limitsModel();
				return (
					model &&
					this.economy.compactionWindow(
						model.contextWindow,
						this.settingsManager.getCompactionSettings(model).reserveTokens,
					)
				);
			},
			contextTokens: () => this.session.getContextUsage()?.tokens,
			compactionSettings: (model) => this.settingsManager.getCompactionSettings(model),
			hasBeforeCompactHandler: () => this.extensionRunner.hasHandlers("session_before_compact"),
			messages: () => this.agent.state.messages,
			leafId: () => this.sessionManager.getLeafId(),
			onBranch: (entryId) => this.sessionManager.getBranch().some((entry) => entry.id === entryId),
			summarize: (signal) => this.summarizer.precomputeSummary(signal),
			// A failed background summary costs nothing: the threshold compaction falls back to its normal request.
			onError: () => {},
		});
		const state = this;
		this.idleCompaction = new IdleCompactionController({
			get hasUI() {
				return typeof state.extensionRunner?.hasUI === "function"
					? state.extensionRunner.hasUI()
					: Boolean(state.extensionUIContext);
			},
			isStreaming: () => this.session.isStreaming,
			isCompacting: () => this.session.isCompacting,
			hasPendingMessages: () => this.session.pendingMessageCount > 0,
			getContextTokens: () => this.session.getContextUsage()?.tokens,
			// Sessions compact at the absolute limit, so a large window never gets half full (audit F-03).
			getEffectiveWindow: () => {
				const contextWindow = this.models.limitsModel()?.contextWindow;
				return contextWindow === undefined ? undefined : Math.min(contextWindow, this.economy.compactionLimit());
			},
			getLeafId: () => this.sessionManager.getLeafId(),
			isCacheWarmerEligible: () => this.cacheWarmer?.isIdleCompactionEligible?.() ?? true,
			cancelCacheWarmer: () => this.cacheWarmer?.cancel(),
			compact: () => this.session.compact(),
			applyPrecomputed: async () => {
				if (this.precompute.state.kind !== "ready") return false;
				await this.manual.runManualCompaction(undefined, undefined, true);
				return true;
			},
			onCompacted: (notice) => {
				this.extensionUIContext?.notify(notice, "info");
			},
			getConfig: () => {
				const compaction = this.settingsManager.getSettings().compaction;
				return {
					enabled: this.session.autoCompactionEnabled,
					idleMinutes: compaction?.idleMinutes,
					idleThresholdRatio: compaction?.idleThresholdRatio,
				};
			},
		});
		this.extensionRunnerRef = config.extensionRunnerRef;
		this.initialActiveToolNames = config.initialActiveToolNames;
		this.usesDefaultTools = config.usesDefaultTools ?? false;
		this.defaultToolModifiers = config.defaultToolModifiers ?? [];
		if (config.allowedToolNames) {
			this.allowedTools = createToolNameMatcher(config.allowedToolNames);
			this.allowlistFiltersMcp =
				config.allowedToolNames.length === 0 || config.allowedToolNames.some((entry) => entry.startsWith("mcp__"));
		}
		this.excludedTools = config.excludedToolNames ? createToolNameMatcher(config.excludedToolNames) : undefined;
		this.baseToolsOverride = config.baseToolsOverride;
		this.sessionStartEvent = config.sessionStartEvent ?? { type: "session_start", reason: "startup" };
		this.maxBudgetUsd = config.maxBudgetUsd;
		this.maxTurns = config.maxTurns;
		this.fallbackModelPattern = config.fallbackModel;
		this.excludeDynamicSystemPromptSections = config.excludeDynamicSystemPromptSections ?? false;
	}

	/** The id provider requests carry as the cache routing key: the Agent's, which a subagent takes from its parent. */
	get requestSessionId(): string {
		return this.agent.sessionId ?? this.session.sessionId;
	}

	/** Whether an eval-gated feature is on (settings.json `experimental.*` or its NYCODE_EXP_* variable). */
	experimental(feature: ExperimentalFeature): boolean {
		return experimentalEnabled(this.settingsManager.getSettings(), process.env, feature);
	}
}
