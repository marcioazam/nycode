import { join } from "node:path";
import { Agent, type AgentMessage, setDefaultStreamFn, type ThinkingLevel } from "@nycode/agent-core";
import type { ModelsSimpleStreamOptions } from "@nycode/ai";
import { isContextManagementDisabledForSession } from "@nycode/ai/api/anthropic-messages";
import { clampThinkingLevel, type Message, type Model, streamSimple } from "@nycode/ai/compat";
import { getAgentDir } from "../../config.ts";
import { resolvePath } from "../../fs/paths.ts";
import { formatNoModelsAvailableMessage } from "../auth/auth-guidance.ts";
import { buildAnthropicContextManagementConfig } from "../compaction/index.ts";
import type { ExtensionRunner, LoadExtensionsResult, SessionStartEvent, ToolDefinition } from "../extensions/index.ts";
import { time } from "../lifecycle/timings.ts";
import { createToolNameMatcher } from "../mcp/mcp-servers.ts";
import { findInitialModel } from "../models/model-resolver.ts";
import { ModelRuntime } from "../models/model-runtime.ts";
import { DEFAULT_THINKING_LEVEL } from "../models/thinking-levels.ts";
import { getBranchSelection } from "../models/virtual-models.ts";
import { RequestFingerprintTracker } from "../prompt-cache/cache-stats.ts";
import { CacheWarmer } from "../prompt-cache/cache-warmer.ts";
import { getClientIdentity } from "../providers/client-identity.ts";
import type { ResourceLoader } from "../resources/resource-loader/types.ts";
import { DefaultResourceLoader } from "../resources/resource-loader.ts";
import { convertToLlm } from "../session/messages.ts";
import { getDefaultSessionDir, SessionManager } from "../session/session-manager.ts";
import { TranscriptMirrorBatcher } from "../session/store/mirror-batcher.ts";
import type { SessionStore, SessionStoreFlushMode } from "../session/store/types.ts";
import { SettingsManager } from "../settings/settings-manager.ts";
import { experimentalEnabled } from "../settings/settings-nycode.ts";
import {
	applyToolModifiers,
	DEFAULT_TOOL_NAMES,
	getToolListError,
	isToolModifier,
} from "../settings/store/settings-merge.ts";
import {
	createBashTool,
	createCodingTools,
	createEditTool,
	createFindTool,
	createGrepTool,
	createLsTool,
	createPowerShellTool,
	createReadOnlyTools,
	createReadTool,
	createWriteTool,
	withFileMutationQueue,
} from "../tools/index.ts";
import { AgentSession } from "./agent-session.ts";
import type { AgentSessionServices } from "./agent-session-services.ts";
import { markRuntimeStreamFunction } from "./compaction/summarization.ts";
import { withoutDeniedTools } from "./hide-denied-tools.ts";
import { resolveAnthropicServerFallbackIds } from "./turn/model-fallback.ts";

// Preserve the pre-0.81 fallback for extensions that construct Agent instances
// or invoke low-level agent loops without supplying streamFn. Agent core remains
// provider-agnostic and does not import nycode-ai/compat itself.
setDefaultStreamFn(streamSimple);

export interface CreateAgentSessionOptions {
	/** Working directory for project-local discovery. Default: process.cwd() */
	cwd?: string;
	/** Global config directory. Default: ~/.nycode/agent */
	agentDir?: string;

	/** Canonical model/auth runtime. Defaults to a runtime using agentDir/auth.json and models.json. */
	modelRuntime?: ModelRuntime;

	/** Model to use. Default: from settings, else first available */
	model?: Model<any>;
	/** Thinking level. Default: from settings, else 'medium' (clamped to model capabilities) */
	thinkingLevel?: ThinkingLevel;
	/** Models available for cycling (Ctrl+P in interactive mode) */
	scopedModels?: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;

	/**
	 * Optional default tool suppression mode when no explicit allowlist is provided.
	 *
	 * - "all": start with no tools enabled
	 * - "builtin": disable the default built-in tools (read, bash, edit, write)
	 *   but keep extension/custom tools enabled
	 */
	noTools?: "all" | "builtin";
	/**
	 * Optional allowlist of tool names or patterns, where `*` matches any characters.
	 *
	 * When omitted, Nycode uses the resolved `defaultTools` setting for the initial
	 * selection when configured. Otherwise it enables the default built-in tools
	 * (read, bash, edit, write). Extension/custom tools remain enabled unless
	 * `noTools` changes that default. When provided, only matching tools are
	 * enabled. MCP tools stay registered for codemode and tool search unless an
	 * entry starts with `mcp__`; then only matching MCP tools are kept. An empty
	 * list, like `noTools: "all"`, disables MCP tools too.
	 *
	 * A list of only `+name` and `-name` entries is not an allowlist: it adds tools
	 * to or removes them from the default selection, like the `defaultTools` setting.
	 * These entries take exact names. Mixing them with plain entries throws.
	 */
	tools?: string[];
	/**
	 * Optional denylist of tool names or patterns to disable. Applies after `tools` when both are
	 * provided, MCP tools included.
	 */
	excludeTools?: string[];
	/** Custom tools to register (in addition to built-in tools). */
	customTools?: ToolDefinition[];

	/** Resource loader. When omitted, DefaultResourceLoader is used. */
	resourceLoader?: ResourceLoader;

	/** Session manager. Default: SessionManager.create(cwd) */
	sessionManager?: SessionManager;
	/** Optional external SessionStore for mirroring transcript entries asynchronously. */
	sessionStore?: SessionStore;
	/** Flush policy for mirrored writes to `sessionStore` ("batched" | "eager"). Default: "batched". */
	sessionStoreFlush?: SessionStoreFlushMode;

	/** Settings manager. Default: SettingsManager.create(cwd, agentDir) */
	settingsManager?: SettingsManager;
	/** Session start event metadata for extension runtime startup. */
	sessionStartEvent?: SessionStartEvent;
	/** Maximum cumulative session spend in USD before aborting further turns. */
	maxBudgetUsd?: number;
	/** Maximum number of assistant turns per prompt run. */
	maxTurns?: number;
	/** Fallback model pattern (`provider/id` or `id`) for overload and refusal recovery. */
	fallbackModel?: string;
	/** Exclude dynamic sections from the system prompt and prepend them on the first user turn. */
	excludeDynamicSystemPromptSections?: boolean;
	/** JSON Schema sent with every session request so the final answer follows it (`--output-schema`). */
	outputSchema?: Record<string, unknown>;
}

/** Result from createAgentSession */
export interface CreateAgentSessionResult {
	/** The created session */
	session: AgentSession;
	/** Extensions result (for UI context setup in interactive mode) */
	extensionsResult: LoadExtensionsResult;
	/** Warning if session was restored with a different model than saved */
	modelFallbackMessage?: string;
}

// Re-exports

export type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionFactory,
	InlineExtension,
	SlashCommandInfo,
	SlashCommandSource,
	ToolDefinition,
} from "../extensions/index.ts";
export type { PromptTemplate } from "../prompts/prompt-templates.ts";
export type { Skill } from "../prompts/skills.ts";
export type { Tool } from "../tools/index.ts";
export * from "./agent-session-runtime.ts";

export {
	withFileMutationQueue,
	// Tool factories (for custom cwd)
	createCodingTools,
	createReadOnlyTools,
	createReadTool,
	createBashTool,
	createEditTool,
	createWriteTool,
	createGrepTool,
	createFindTool,
	createLsTool,
	createPowerShellTool,
};

// Helper Functions

function getDefaultAgentDir(): string {
	return getAgentDir();
}

/**
 * Same message for the provider: the same object, or the same role and fields apart from `timestamp`.
 * Session projection recreates custom messages and summaries with new objects and timestamps; the JSON
 * comparison only runs on messages that lost identity (the reprojected ones are small).
 */
export function nycodeSameContextMessage(a: AgentMessage | undefined, b: AgentMessage | undefined): boolean {
	if (a === b) return true;
	if (!a || !b || a.role !== b.role) return false;
	// Field-wise JSON comparison needs a string-keyed view; context messages are plain data objects.
	const ra = a as unknown as Record<string, unknown>;
	const rb = b as unknown as Record<string, unknown>;
	for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
		if (k !== "timestamp" && ra[k] !== rb[k] && JSON.stringify(ra[k]) !== JSON.stringify(rb[k])) return false;
	}
	return true;
}

/**
 * Create an AgentSession with the specified options.
 *
 * @example
 * ```typescript
 * // Minimal - uses defaults
 * const { session } = await createAgentSession();
 *
 * // With explicit model
 * import { getModel } from '@nycode/ai';
 * const { session } = await createAgentSession({
 *   model: getModel('anthropic', 'claude-opus-4-5'),
 *   thinkingLevel: 'high',
 * });
 *
 * // Continue previous session
 * const { session, modelFallbackMessage } = await createAgentSession({
 *   continueSession: true,
 * });
 *
 * // Full control
 * const loader = new DefaultResourceLoader({
 *   cwd: process.cwd(),
 *   agentDir: getAgentDir(),
 *   settingsManager: SettingsManager.create(),
 * });
 * await loader.reload();
 * const { session } = await createAgentSession({
 *   model: myModel,
 *   tools: ["read", "bash"],
 *   resourceLoader: loader,
 *   sessionManager: SessionManager.inMemory(),
 * });
 * ```
 */
export async function createAgentSession(options: CreateAgentSessionOptions = {}): Promise<CreateAgentSessionResult> {
	const cwd = resolvePath(options.cwd ?? options.sessionManager?.getCwd() ?? process.cwd());
	const agentDir = options.agentDir ? resolvePath(options.agentDir) : getDefaultAgentDir();
	let resourceLoader = options.resourceLoader;

	const authPath = options.agentDir ? join(agentDir, "auth.json") : undefined;
	const modelsPath = options.agentDir ? join(agentDir, "models.json") : undefined;
	const modelRuntime = options.modelRuntime ?? (await ModelRuntime.create({ authPath, modelsPath }));

	const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
	const sessionManager = options.sessionManager ?? SessionManager.create(cwd, getDefaultSessionDir(cwd, agentDir));
	if (options.sessionStore) {
		const mirrorBatcher = new TranscriptMirrorBatcher({
			store: options.sessionStore,
			flushMode: options.sessionStoreFlush ?? "batched",
			onWritesLost: (event) => {
				sessionManager.notifyWritesLost(event);
			},
		});
		sessionManager.attachMirrorBatcher(mirrorBatcher, {
			projectKey: cwd,
			sessionId: sessionManager.getSessionId(),
		});
	}

	if (!resourceLoader) {
		resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
		await resourceLoader.reload();
		time("resourceLoader.reload");
	}

	// Check if session has existing data to restore
	const existingSession = sessionManager.buildSessionContext();
	const hasExistingSession = existingSession.messages.length > 0;
	const hasThinkingEntry = sessionManager.getBranch().some((entry) => entry.type === "thinking_level_change");

	let model = options.model;
	let modelFallbackMessage: string | undefined;
	// A saved model the registry no longer has is not replaced: the session opens without a model.
	let savedModelRetired = false;

	// Assistant messages name the physical model that answered, so a virtual selection is only in
	// model_change entries.
	const sessionModel = getBranchSelection(sessionManager.getBranch(), (provider, modelId) =>
		modelRuntime.getModel(provider, modelId),
	);

	// If session has data, try to restore model from it
	if (!model && hasExistingSession && sessionModel) {
		const restoredModel = modelRuntime.getModel(sessionModel.provider, sessionModel.modelId);
		if (restoredModel && modelRuntime.hasConfiguredAuth(restoredModel.provider)) {
			model = restoredModel;
		}
		if (!restoredModel) {
			savedModelRetired = true;
			modelFallbackMessage = `Model ${sessionModel.provider}/${sessionModel.modelId} is no longer available; choose one with /model`;
		} else if (!model) {
			modelFallbackMessage = `Could not restore model ${sessionModel.provider}/${sessionModel.modelId}`;
		}
	}

	// If still no model, use findInitialModel (checks settings default, then provider defaults)
	if (!model && !savedModelRetired) {
		const result = await findInitialModel({
			scopedModels: [],
			isContinuing: hasExistingSession,
			defaultProvider: settingsManager.getDefaultProvider(),
			defaultModelId: settingsManager.getDefaultModel(),
			defaultThinkingLevel: settingsManager.getDefaultThinkingLevel(),
			modelThinkingLevels: settingsManager.getAllModelThinkingLevels(),
			modelRuntime,
		});
		model = result.model;
		if (!model) {
			modelFallbackMessage = formatNoModelsAvailableMessage();
		} else if (modelFallbackMessage) {
			modelFallbackMessage += `. Using ${model.provider}/${model.id}`;
		}
	}

	let thinkingLevel = options.thinkingLevel;

	// If session has data, restore thinking level from it
	if (thinkingLevel === undefined && hasExistingSession) {
		thinkingLevel = hasThinkingEntry
			? (existingSession.thinkingLevel as ThinkingLevel)
			: (settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL);
	}

	// Fall back to per-model override, then global default
	if (thinkingLevel === undefined && model) {
		const perModel = settingsManager.getModelThinkingLevel(model.provider, model.id);
		if (perModel) {
			thinkingLevel = perModel;
		}
	}
	if (thinkingLevel === undefined) {
		thinkingLevel = settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL;
	}

	// Clamp to model capabilities
	if (!model) {
		thinkingLevel = "off";
	} else {
		thinkingLevel = clampThinkingLevel(model, thinkingLevel) as ThinkingLevel;
	}

	const toolListError = options.tools ? getToolListError(options.tools) : undefined;
	if (toolListError) throw new Error(`Invalid tools option: ${toolListError}`);
	const defaultToolNames = options.noTools ? [] : (settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES);
	// A `tools` list of only `+name`/`-name` entries changes the default selection instead of
	// replacing it, like the `defaultTools` setting.
	const toolModifiers = options.tools?.some(isToolModifier) ? options.tools : undefined;
	const selectedToolNames = toolModifiers ? applyToolModifiers(defaultToolNames, toolModifiers) : options.tools;
	const allowedToolNames = toolModifiers
		? options.noTools === "all"
			? selectedToolNames
			: undefined
		: (options.tools ?? (options.noTools === "all" ? [] : undefined));
	const excludedToolNames = options.excludeTools;
	const isExcludedTool = excludedToolNames ? createToolNameMatcher(excludedToolNames) : undefined;
	const initialToolCandidates = (selectedToolNames ?? defaultToolNames).filter((name) => !isExcludedTool?.(name));
	// experimental.hideDeniedTools: a tool a `deny` rule removes entirely never reaches the prompt or the schema.
	const initialActiveToolNames = experimentalEnabled(settingsManager.getSettings(), process.env, "hideDeniedTools")
		? withoutDeniedTools(initialToolCandidates, cwd, () => settingsManager.isProjectTrusted())
		: initialToolCandidates;

	// Create convertToLlm wrapper that filters images if blockImages is enabled (defense-in-depth)
	const convertToLlmWithBlockImages = (messages: AgentMessage[]): Message[] => {
		const converted = convertToLlm(messages);
		// Check setting dynamically so mid-session changes take effect
		if (!settingsManager.getBlockImages()) {
			return converted;
		}
		// Filter out ImageContent from all messages, replacing with text placeholder
		return converted.map((msg) => {
			if (msg.role === "user" || msg.role === "toolResult") {
				const content = msg.content;
				if (Array.isArray(content)) {
					const hasImages = content.some((c) => c.type === "image");
					if (hasImages) {
						const filteredContent = content
							.map((c) =>
								c.type === "image" ? { type: "text" as const, text: "Image reading is disabled." } : c,
							)
							.filter(
								(c, i, arr) =>
									// Dedupe consecutive "Image reading is disabled." texts
									!(
										c.type === "text" &&
										c.text === "Image reading is disabled." &&
										i > 0 &&
										arr[i - 1].type === "text" &&
										(arr[i - 1] as { type: "text"; text: string }).text === "Image reading is disabled."
									),
							);
						return { ...msg, content: filteredContent };
					}
				}
			}
			return msg;
		});
	};

	const extensionRunnerRef: { current?: ExtensionRunner } = {};
	const cacheWarmer = new CacheWarmer(
		modelRuntime,
		sessionManager,
		() => settingsManager.getCacheWarmingMode(),
		async (event) => extensionRunnerRef.current?.emitCacheWarmingDecision(event) ?? event.action,
	);
	const requestFingerprints = new RequestFingerprintTracker();
	const sessionOutputSchema = options.outputSchema;
	// A subagent routes its provider requests (cache affinity) with its parent's key; the session keeps its own id.
	const cacheAffinityKey = process.env.NYCODE_CACHE_AFFINITY_KEY || undefined;
	const requestSessionId = () => cacheAffinityKey ?? sessionManager.getSessionId();
	const buildRequestOptions = (
		model: Model<any>,
		options: ModelsSimpleStreamOptions = {},
	): ModelsSimpleStreamOptions => {
		const providerRetrySettings = settingsManager.getProviderRetrySettings();
		const httpIdleTimeoutMs = settingsManager.getHttpIdleTimeoutMs();
		const effectiveTimeoutMs = httpIdleTimeoutMs === 0 ? 2147483647 : httpIdleTimeoutMs;
		const headerRunner = extensionRunnerRef.current;
		const compactionSettings = settingsManager.getSettings().compaction;
		const sessionId = options.sessionId ?? requestSessionId();
		const contextManagement =
			options.contextManagement ??
			(isContextManagementDisabledForSession(sessionId)
				? undefined
				: buildAnthropicContextManagementConfig({
						api: model.api,
						microcompact: compactionSettings?.microcompact,
						contextManagement: compactionSettings?.contextManagement,
						env: process.env,
					}));
		return {
			...options,
			...(contextManagement ? { contextManagement } : {}),
			timeoutMs: options.timeoutMs ?? providerRetrySettings.timeoutMs ?? effectiveTimeoutMs,
			websocketConnectTimeoutMs: options.websocketConnectTimeoutMs ?? settingsManager.getWebSocketConnectTimeoutMs(),
			maxRetries: options.maxRetries ?? providerRetrySettings.maxRetries,
			maxRetryDelayMs: options.maxRetryDelayMs ?? providerRetrySettings.maxRetryDelayMs,
			// Replaces the agent loop's default identity.
			identity: getClientIdentity(),
			// experimental.openaiLowVerbosity: absent unless on, so the request is unchanged otherwise.
			...(options.textVerbosity === undefined &&
			experimentalEnabled(settingsManager.getSettings(), process.env, "openaiLowVerbosity")
				? { textVerbosity: "low" as const }
				: {}),
			transformHeaders: async (headers) =>
				headerRunner?.hasHandlers("before_provider_headers")
					? headerRunner.emitBeforeProviderHeaders(headers)
					: headers,
		};
	};
	// Warm only requests for the selected model. Requests a virtual selection routed, or that an
	// extension redirected, may not be repeated by the next request, so warming them could be wasted.
	const cacheContextIsCurrent = (requestModel: Model<any>) => {
		const messages = agent.state.messages;
		return () => {
			const currentModel = agent.state.model;
			const currentMessages = agent.state.messages;
			return (
				currentModel.provider === requestModel.provider &&
				currentModel.id === requestModel.id &&
				messages.length <= currentMessages.length &&
				// nycode: K1 compare context messages by content identity, not by object identity (keeps the prompt cache warm)
				messages.every((message, index) => nycodeSameContextMessage(currentMessages[index], message))
			);
		};
	};
	const transformProviderPayload = async (payload: unknown) => {
		const runner = extensionRunnerRef.current;
		if (!runner?.hasHandlers("before_provider_request")) return payload;
		return runner.emitBeforeProviderRequest(payload);
	};
	const handleProviderResponse: NonNullable<ModelsSimpleStreamOptions["onResponse"]> = async (response) => {
		const runner = extensionRunnerRef.current;
		if (!runner?.hasHandlers("after_provider_response")) return;
		await runner.emit({
			type: "after_provider_response",
			status: response.status,
			headers: response.headers,
		});
	};
	const handleProviderStreamEvent: NonNullable<ModelsSimpleStreamOptions["onProviderStreamEvent"]> = async (
		data,
		model,
	) => {
		const runner = extensionRunnerRef.current;
		if (!runner?.hasHandlers("provider_stream_event")) return;
		await runner.emit({
			data,
			type: "provider_stream_event",
			provider: model.provider,
			api: model.api,
			model: model.id,
		});
	};

	const sessionFallbackModel = options.fallbackModel;
	const agent = new Agent({
		initialState: {
			systemPrompt: "",
			model,
			thinkingLevel,
			tools: [],
			messages: existingSession.messages,
		},
		convertToLlm: convertToLlmWithBlockImages,
		streamFn: async (model, context, options) => {
			// Only session turns carry the schema; compaction and summaries share this function with other ids.
			let requestOptions = buildRequestOptions(
				model,
				sessionOutputSchema && options?.sessionId === requestSessionId()
					? { ...options, outputSchema: sessionOutputSchema }
					: options,
			);
			if (model.api === "anthropic-messages" && requestOptions.fallbackModels === undefined) {
				const fallbackSettings = settingsManager.getNycodeSettings().fallback;
				if (fallbackSettings.onOverload) {
					const fallbackModels = resolveAnthropicServerFallbackIds(
						model,
						sessionFallbackModel ?? fallbackSettings.model,
						modelRuntime.getAvailableSnapshot(),
					);
					if (fallbackModels) {
						requestOptions = { ...requestOptions, fallbackModels };
					}
				}
			}
			// Compaction and summaries use their own routing ids; only session requests
			// replace the cache entry, so warming restarts from them. Keep warming while
			// the current transcript still extends the request's prefix. Agent state may
			// shallow-copy the messages array or refresh the model object without changing
			// the provider request, so top-level object identity is not a valid cache key.
			if (options?.sessionId === requestSessionId()) {
				requestFingerprints.record(context);
				cacheWarmer.start({ model, context, options: requestOptions }, cacheContextIsCurrent(model));
			}
			return modelRuntime.streamSimple(model, context, requestOptions);
		},
		onPayload: transformProviderPayload,
		onResponse: handleProviderResponse,
		onProviderStreamEvent: handleProviderStreamEvent,
		sessionId: requestSessionId(),
		transformContext: async (messages) => {
			const runner = extensionRunnerRef.current;
			if (!runner) return messages;
			return runner.emitContext(messages);
		},
		steeringMode: settingsManager.getSteeringMode(),
		followUpMode: settingsManager.getFollowUpMode(),
		transport: settingsManager.getTransport(),
		thinkingBudgets: settingsManager.getThinkingBudgets(),
		maxRetryDelayMs: settingsManager.getProviderRetrySettings().maxRetryDelayMs,
	});
	// This stream resolves auth through modelRuntime, so summaries must not pre-resolve it (#11520).
	markRuntimeStreamFunction(agent.streamFunction, modelRuntime);

	// Restore missing settings metadata for older sessions.
	if (hasExistingSession) {
		if (!hasThinkingEntry) {
			sessionManager.appendThinkingLevelChange(thinkingLevel);
		}
	} else {
		// Save initial model and thinking level for new sessions so they can be restored on resume
		if (model) {
			sessionManager.appendModelChange(model.provider, model.id);
		}
		sessionManager.appendThinkingLevelChange(thinkingLevel);
	}

	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager,
		cwd,
		scopedModels: options.scopedModels,
		resourceLoader,
		customTools: options.customTools,
		modelRuntime,
		cacheWarmer,
		requestFingerprints,
		initialActiveToolNames,
		usesDefaultTools: (options.tools === undefined || toolModifiers !== undefined) && !options.noTools,
		defaultToolModifiers: toolModifiers,
		allowedToolNames,
		excludedToolNames,
		extensionRunnerRef,
		sessionStartEvent: options.sessionStartEvent,
		maxBudgetUsd: options.maxBudgetUsd,
		maxTurns: options.maxTurns,
		fallbackModel: options.fallbackModel,
		excludeDynamicSystemPromptSections: options.excludeDynamicSystemPromptSections,
	});

	const extensionsResult = resourceLoader.getExtensions();

	return {
		session,
		extensionsResult,
		modelFallbackMessage,
	};
}

/**
 * Inputs for creating an AgentSession from already-created services.
 *
 * Use this after services exist and any cwd-bound model/tool/session options
 * have been resolved against those services.
 */
export interface CreateAgentSessionFromServicesOptions {
	services: AgentSessionServices;
	sessionManager: SessionManager;
	sessionStartEvent?: SessionStartEvent;
	model?: Model<any>;
	thinkingLevel?: ThinkingLevel;
	scopedModels?: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;
	tools?: string[];
	excludeTools?: CreateAgentSessionOptions["excludeTools"];
	noTools?: CreateAgentSessionOptions["noTools"];
	customTools?: ToolDefinition[];
	maxBudgetUsd?: number;
	maxTurns?: number;
	fallbackModel?: string;
	excludeDynamicSystemPromptSections?: boolean;
	outputSchema?: CreateAgentSessionOptions["outputSchema"];
}

/**
 * Create an AgentSession from previously created services.
 *
 * This keeps session creation separate from service creation so callers can
 * resolve model, thinking, tools, and other session inputs against the target
 * cwd before constructing the session.
 */
export async function createAgentSessionFromServices(
	options: CreateAgentSessionFromServicesOptions,
): Promise<CreateAgentSessionResult> {
	return createAgentSession({
		cwd: options.services.cwd,
		agentDir: options.services.agentDir,
		modelRuntime: options.services.modelRuntime,
		settingsManager: options.services.settingsManager,
		resourceLoader: options.services.resourceLoader,
		sessionManager: options.sessionManager,
		model: options.model,
		thinkingLevel: options.thinkingLevel,
		scopedModels: options.scopedModels,
		tools: options.tools,
		excludeTools: options.excludeTools,
		noTools: options.noTools,
		customTools: options.customTools,
		outputSchema: options.outputSchema,
		sessionStartEvent: options.sessionStartEvent,
		maxBudgetUsd: options.maxBudgetUsd,
		maxTurns: options.maxTurns,
		fallbackModel: options.fallbackModel,
		excludeDynamicSystemPromptSections: options.excludeDynamicSystemPromptSections,
	});
}
