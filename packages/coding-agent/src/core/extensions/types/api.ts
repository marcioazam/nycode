// ExtensionAPI: the object an extension factory receives.

import type { ThinkingLevel } from "@nycode/agent-core";
import type { ImageContent, Model, Provider, TextContent, Usage } from "@nycode/ai";
import type { KeyId } from "@nycode/tui";
import type { TSchema } from "typebox";
import type { EventBus } from "../../event-bus.ts";
import type { ExecOptions, ExecResult } from "../../exec/exec.ts";
import type { McpServerConfig, RegisteredMcpServer } from "../../mcp/mcp-servers.ts";
import type { CacheWarmingDecisionEvent, CacheWarmingDecisionEventResult } from "../../prompt-cache/cache-warmer.ts";
import type { SlashCommandInfo } from "../../resources/slash-commands.ts";
import type { CustomMessage } from "../../session/messages.ts";
import type { Settings } from "../../settings/settings-manager.ts";
import type { ManagedTimers } from "../managed-timers.ts";
import type { ExtensionContext } from "./context.ts";
import type {
	AfterProviderResponseEvent,
	AgentBeforeSettleEvent,
	AgentEndEvent,
	AgentSettledEvent,
	AgentStartEvent,
	BeforeAgentStartEvent,
	BeforeProviderHeadersEvent,
	BeforeProviderRequestEvent,
	ContextEvent,
	ContextWithSystemEvent,
	InputEvent,
	InputEventResult,
	MessageEndEvent,
	MessageStartEvent,
	MessageUpdateEvent,
	ModelFallbackEvent,
	ModelSelectEvent,
	ProviderStreamEvent,
	ThinkingLevelSelectEvent,
	ToolExecutionEndEvent,
	ToolExecutionStartEvent,
	ToolExecutionUpdateEvent,
	TurnEndEvent,
	TurnStartEvent,
	UIPromptEndEvent,
	UIPromptStartEvent,
	UserBashEvent,
} from "./events/agent.ts";
import type {
	AgentBeforeSettleEventResult,
	BeforeAgentStartEventResult,
	BeforeProviderRequestEventResult,
	ContextEventResult,
	MessageEndEventResult,
	SessionBeforeCompactResult,
	SessionBeforeForkResult,
	SessionBeforeSwitchResult,
	SessionBeforeTreeResult,
	ToolCallEventResult,
	ToolResultEventResult,
	TurnEndEventResult,
	UserBashEventResult,
} from "./events/results.ts";
import type {
	McpServersChangeEvent,
	ProjectTrustHandler,
	ResourcesDiscoverEvent,
	ResourcesDiscoverResult,
	SessionBeforeCompactEvent,
	SessionBeforeForkEvent,
	SessionBeforeSwitchEvent,
	SessionBeforeTreeEvent,
	SessionCompactEvent,
	SessionCompactFailedEvent,
	SessionInfoChangedEvent,
	SessionShutdownEvent,
	SessionStartEvent,
	SessionTreeEvent,
} from "./events/session.ts";
import type { ToolCallEvent, ToolResultEvent } from "./events/tool-call-and-result.ts";
import type { ExtensionMiddlewareControl } from "./origin-and-policy.ts";
import type { ExtensionVirtualModel, ProviderConfig } from "./provider-config.ts";
import type { EntryRenderer, MarkdownTransformer, MarkdownTransformerOptions, MessageRenderer } from "./rendering.ts";
import type { UsageRecord } from "./runtime/actions.ts";
import type { RegisteredCommand } from "./runtime/registrations.ts";
import type { ToolDefinition, ToolInfo, ToolRendererResolver } from "./tool-definition.ts";

// ============================================================================
// Extension API
// ============================================================================

/** Handler function type for events */
export type ExtensionHandler<E, R = undefined> = (
	event: E,
	ctx: ExtensionContext,
	next?: ExtensionMiddlewareControl<E, R | undefined>,
	// biome-ignore lint/suspicious/noConfusingVoidType: void allows bare return statements
) => Promise<R | void> | R | void;

/**
 * ExtensionAPI passed to extension factory functions.
 */
export interface ExtensionAPI {
	// =========================================================================
	// Event Subscription
	// =========================================================================

	on(event: "project_trust", handler: ProjectTrustHandler): () => void;
	on(
		event: "resources_discover",
		handler: ExtensionHandler<ResourcesDiscoverEvent, ResourcesDiscoverResult>,
	): () => void;
	on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): () => void;
	on(event: "session_info_changed", handler: ExtensionHandler<SessionInfoChangedEvent>): () => void;
	on(
		event: "session_before_switch",
		handler: ExtensionHandler<SessionBeforeSwitchEvent, SessionBeforeSwitchResult>,
	): () => void;
	on(
		event: "session_before_fork",
		handler: ExtensionHandler<SessionBeforeForkEvent, SessionBeforeForkResult>,
	): () => void;
	on(
		event: "session_before_compact",
		handler: ExtensionHandler<SessionBeforeCompactEvent, SessionBeforeCompactResult>,
	): () => void;
	on(event: "session_compact", handler: ExtensionHandler<SessionCompactEvent>): () => void;
	on(event: "session_compact_failed", handler: ExtensionHandler<SessionCompactFailedEvent>): () => void;
	on(event: "session_shutdown", handler: ExtensionHandler<SessionShutdownEvent>): () => void;
	on(event: "mcp_servers_change", handler: ExtensionHandler<McpServersChangeEvent>): () => void;
	on(
		event: "session_before_tree",
		handler: ExtensionHandler<SessionBeforeTreeEvent, SessionBeforeTreeResult>,
	): () => void;
	on(event: "session_tree", handler: ExtensionHandler<SessionTreeEvent>): () => void;
	on(event: "context", handler: ExtensionHandler<ContextEvent, ContextEventResult>): () => void;
	on(event: "context_with_system", handler: ExtensionHandler<ContextWithSystemEvent, ContextEventResult>): () => void;
	on(
		event: "cache_warming_decision",
		handler: ExtensionHandler<CacheWarmingDecisionEvent, CacheWarmingDecisionEventResult>,
	): () => void;
	on(
		event: "before_provider_request",
		handler: ExtensionHandler<BeforeProviderRequestEvent, BeforeProviderRequestEventResult>,
	): () => void;
	on(event: "before_provider_headers", handler: ExtensionHandler<BeforeProviderHeadersEvent>): () => void;
	on(event: "after_provider_response", handler: ExtensionHandler<AfterProviderResponseEvent>): () => void;
	on(event: "provider_stream_event", handler: ExtensionHandler<ProviderStreamEvent>): () => void;
	on(
		event: "before_agent_start",
		handler: ExtensionHandler<BeforeAgentStartEvent, BeforeAgentStartEventResult>,
	): () => void;
	on(event: "agent_start", handler: ExtensionHandler<AgentStartEvent>): () => void;
	on(event: "agent_end", handler: ExtensionHandler<AgentEndEvent>): () => void;
	on(
		event: "agent_before_settle",
		handler: ExtensionHandler<AgentBeforeSettleEvent, AgentBeforeSettleEventResult>,
	): () => void;
	on(event: "agent_settled", handler: ExtensionHandler<AgentSettledEvent>): () => void;
	on(event: "ui_prompt_start", handler: ExtensionHandler<UIPromptStartEvent>): () => void;
	on(event: "ui_prompt_end", handler: ExtensionHandler<UIPromptEndEvent>): () => void;
	on(event: "turn_start", handler: ExtensionHandler<TurnStartEvent>): () => void;
	on(event: "turn_end", handler: ExtensionHandler<TurnEndEvent, TurnEndEventResult>): () => void;
	on(event: "message_start", handler: ExtensionHandler<MessageStartEvent>): () => void;
	on(event: "message_update", handler: ExtensionHandler<MessageUpdateEvent>): () => void;
	on(event: "message_end", handler: ExtensionHandler<MessageEndEvent, MessageEndEventResult>): () => void;
	on(event: "tool_execution_start", handler: ExtensionHandler<ToolExecutionStartEvent>): () => void;
	on(event: "tool_execution_update", handler: ExtensionHandler<ToolExecutionUpdateEvent>): () => void;
	on(event: "tool_execution_end", handler: ExtensionHandler<ToolExecutionEndEvent>): () => void;
	on(event: "model_select", handler: ExtensionHandler<ModelSelectEvent>): () => void;
	on(event: "model_fallback", handler: ExtensionHandler<ModelFallbackEvent>): () => void;
	on(event: "thinking_level_select", handler: ExtensionHandler<ThinkingLevelSelectEvent>): () => void;
	on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): () => void;
	on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>): () => void;
	on(event: "user_bash", handler: ExtensionHandler<UserBashEvent, UserBashEventResult>): () => void;
	on(event: "input", handler: ExtensionHandler<InputEvent, InputEventResult>): () => void;

	// =========================================================================
	// Tool Registration
	// =========================================================================

	/** Register a tool that the LLM can call. Returns a disposer that unregisters it. */
	// `any` default of TState: see ToolDefinition.
	registerTool<TParams extends TSchema = TSchema, TDetails = unknown, TState = any>(
		tool: ToolDefinition<TParams, TDetails, TState>,
	): () => void;

	/** Unregister a tool previously registered by this extension. Returns true if removed. */
	unregisterTool(name: string): boolean;

	// =========================================================================
	// Command, Shortcut, Flag Registration
	// =========================================================================

	/** Register a custom command. Returns a disposer that unregisters it. */
	registerCommand(name: string, options: Omit<RegisteredCommand, "name" | "sourceInfo">): () => void;

	/** Unregister a command previously registered by this extension. Returns true if removed. */
	unregisterCommand(name: string): boolean;

	/** Register a keyboard shortcut. Returns a disposer that unregisters it. */
	registerShortcut(
		shortcut: KeyId,
		options: {
			description?: string;
			/** The keybinding id (keybindings.json) this shortcut implements: its own default key is then no conflict. */
			keybinding?: string;
			handler: (ctx: ExtensionContext) => Promise<void> | void;
		},
	): () => void;

	/** Unregister a keyboard shortcut previously registered by this extension. Returns true if removed. */
	unregisterShortcut(shortcut: KeyId): boolean;

	/** Register a CLI flag. Returns a disposer that unregisters it. */
	registerFlag(
		name: string,
		options:
			| {
					description?: string;
					type: "boolean";
					default?: boolean;
			  }
			| {
					description?: string;
					type: "string";
					default?: string;
			  },
	): () => void;

	/** Unregister a CLI flag previously registered by this extension. Returns true if removed. */
	unregisterFlag(name: string): boolean;

	/** Get the value of a registered CLI flag. */
	getFlag(name: string): boolean | string | undefined;

	// =========================================================================
	// Message Rendering
	// =========================================================================

	/** Register a custom renderer for CustomMessageEntry. */
	registerMessageRenderer<T = unknown>(customType: string, renderer: MessageRenderer<T>): void;

	/**
	 * Register a transformer for Markdown before Nycode renders it in interactive mode. By default it runs on user,
	 * assistant and thinking Markdown; `options.messageTypes` selects the surfaces instead.
	 */
	registerMarkdownTransformer(transformer: MarkdownTransformer, options?: MarkdownTransformerOptions): void;

	/** Register a custom renderer for CustomEntry. Custom entries do not participate in LLM context. */
	registerEntryRenderer<T = unknown>(customType: string, renderer: EntryRenderer<T>): void;

	/** Choose how tool calls are drawn. Resolvers run in extension load order. */
	registerToolRenderer(resolver: ToolRendererResolver): void;

	// =========================================================================
	// Actions
	// =========================================================================

	/** Send a custom message to the session. */
	sendMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): void;

	/**
	 * Send a user message to the agent. Always triggers a turn.
	 * When the agent is streaming, use deliverAs to specify how to queue the message.
	 * Set expandPromptTemplates to dispatch extension commands and expand skill commands and prompt templates.
	 */
	sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
	): void;

	/** Append a custom entry to the session for state persistence (not sent to LLM). */
	appendEntry<T = unknown>(customType: string, data?: T): void;

	/**
	 * Record model usage that the session's own messages do not carry, such as a subagent's run in its
	 * own session or auxiliary calls (e.g. /btw, /goal, session-title, hooks). Session totals and the
	 * footer count it; it is not sent to the LLM.
	 */
	appendUsage(record: UsageRecord): void;
	appendUsage(kind: string, provider: string, model: string, usage: Usage, note?: string): void;

	// =========================================================================
	// Session Metadata
	// =========================================================================

	/** Set the session display name (shown in session selector). */
	setSessionName(name: string, options?: { source?: "auto" | "user" }): void;

	/** Get the current session name, if set. */
	getSessionName(): string | undefined;

	/** Set or clear a label on an entry. Labels are user-defined markers for bookmarking/navigation. */
	setLabel(entryId: string, label: string | undefined): void;

	/** Execute a shell command. */
	exec(command: string, args: string[], options?: ExecOptions): Promise<ExecResult>;

	/** Get the names of the active tools, which are the tools declared to the model. */
	getActiveTools(): string[];

	/** Get all configured tools with parameter schema, prompt guidelines, exposure, and source metadata. */
	getAllTools(): ToolInfo[];

	/** Get a copy of the effective settings (global and project settings merged, with overrides). */
	getSettings(): Settings;

	/**
	 * Set the active tools by name. Unknown and `hidden` tools are ignored. Tools with `codemode` or
	 * `deferred` exposure stay callable from codemode scripts whether active or not.
	 */
	setActiveTools(toolNames: string[]): void;

	/** Get available slash commands in the current session. */
	getCommands(): SlashCommandInfo[];

	// =========================================================================
	// Model and Thinking Level
	// =========================================================================

	/**
	 * Set the model for the current session without changing the configured default for new sessions.
	 * Returns false if authentication is not configured for the model's provider.
	 */
	// `any`: the API type of a model is chosen by the provider; extensions accept every model.
	setModel(model: Model<any>): Promise<boolean>;

	/** Get current thinking level. */
	getThinkingLevel(): ThinkingLevel;

	/**
	 * Set the thinking level (clamped to model capabilities) for the current session without changing the configured default
	 * for new sessions.
	 */
	setThinkingLevel(level: ThinkingLevel): void;

	// =========================================================================
	// Provider Registration
	// =========================================================================

	/**
	 * Register or override a model provider.
	 *
	 * If `models` is provided: replaces all existing models for this provider.
	 * If only `baseUrl` is provided: overrides the URL for existing models.
	 * If `oauth` is provided: registers OAuth provider for /login support.
	 * If `streamSimple` is provided: registers a custom API stream handler.
	 *
	 * During initial extension load this call is queued and applied once the
	 * runner has bound its context. After that it takes effect immediately, so
	 * it is safe to call from command handlers or event callbacks without
	 * requiring a `/reload`.
	 *
	 * @example
	 * // Register a new provider with custom models
	 * nycode.registerProvider("my-proxy", {
	 *   baseUrl: "https://proxy.example.com",
	 *   apiKey: "$PROXY_API_KEY",
	 *   api: "anthropic-messages",
	 *   models: [
	 *     {
	 *       id: "claude-sonnet-4-20250514",
	 *       name: "Claude 4 Sonnet (proxy)",
	 *       reasoning: false,
	 *       input: ["text", "image"],
	 *       cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	 *       contextWindow: 200000,
	 *       maxTokens: 16384
	 *     }
	 *   ]
	 * });
	 *
	 * @example
	 * // Override baseUrl for an existing provider
	 * nycode.registerProvider("anthropic", {
	 *   baseUrl: "https://proxy.example.com"
	 * });
	 *
	 * @example
	 * // Register provider with OAuth support
	 * nycode.registerProvider("corporate-ai", {
	 *   baseUrl: "https://ai.corp.com",
	 *   api: "openai-responses",
	 *   models: [...],
	 *   oauth: {
	 *     name: "Corporate AI (SSO)",
	 *     async login(callbacks) { ... },
	 *     async refreshToken(credentials) { ... },
	 *     getApiKey(credentials) { return credentials.access; }
	 *   }
	 * });
	 */
	registerProvider(provider: Provider): void;
	registerProvider(name: string, config: ProviderConfig): void;

	/**
	 * Unregister a previously registered provider.
	 *
	 * Removes all models belonging to the named provider and restores any
	 * built-in models that were overridden by it. Has no effect if the provider
	 * is not currently registered.
	 *
	 * Like `registerProvider`, this takes effect immediately when called after
	 * the initial load phase.
	 *
	 * @example
	 * nycode.unregisterProvider("my-proxy");
	 */
	unregisterProvider(name: string): void;

	// =========================================================================
	// MCP Servers
	// =========================================================================

	/**
	 * Register an MCP server for this session, with the same config as an `mcpServers` entry in
	 * `mcp.json`. The server connects next to the configured servers: on `session_start` when
	 * registered during extension load, right away when registered later. Registering a name again
	 * replaces the extension's earlier registration.
	 *
	 * The registration is not saved; register again on every load. A server of the same name in
	 * `mcp.json` takes precedence. Throws for invalid configs and for names another extension
	 * registered. When no loaded extension handles MCP servers (for example because another MCP
	 * extension replaced the built-in one), the registration is reported as an extension error.
	 *
	 * @example
	 * nycode.registerMcpServer("jira", { url: "https://mcp.example.com/jira" });
	 */
	registerMcpServer(name: string, config: McpServerConfig): void;

	/** Remove an MCP server this extension registered and close its connection. */
	unregisterMcpServer(name: string): void;

	/** Every MCP server registered by extensions. For extensions that connect MCP servers. */
	getMcpServers(): RegisteredMcpServer[];

	/**
	 * Register a virtual model: a selectable catalog entry that routes each request to a physical
	 * model. The selection (`ctx.model`, `model_change` entries) names the virtual model; assistant
	 * messages record the physical model and thinking level the router picked.
	 *
	 * `provider` may be any provider id, including one with physical models, and may list several
	 * virtual models. Registering the same provider and id again replaces the virtual model. See
	 * docs/virtual-models.md.
	 */
	registerVirtualModel<TState = unknown>(model: ExtensionVirtualModel<TState>): void;

	/** Remove a virtual model registered with `registerVirtualModel()`. */
	unregisterVirtualModel(provider: string, id: string): void;

	/** Shared event bus for extension communication. */
	events: EventBus;

	/**
	 * Timers owned by this extension: each is `unref`'d (never keeps the process alive) and all are
	 * cleared on `session_shutdown`. Created on first access.
	 */
	readonly timers: ManagedTimers;
}
