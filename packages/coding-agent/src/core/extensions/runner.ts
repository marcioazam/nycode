/**
 * Extension runner - executes extensions and manages their lifecycle.
 *
 * The class owns the state and the public surface; context building, event dispatch and registry queries live in
 * `runner/` as functions that read that state explicitly.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { ImageContent, ProviderHeaders } from "@nycode/ai";
import type { KeyId } from "@nycode/tui";
import type { KeybindingsConfig } from "../keybindings/keybindings.ts";
import type { ModelRegistry } from "../models/model-registry.ts";
import type { CacheWarmingAction } from "../prompt-cache/cache-warmer.ts";
import { CacheBustTracker } from "../prompt-cache/prefix-cache-guard.ts";
import type { BuildSystemPromptOptions } from "../prompts/system-prompt.ts";
import { normalizeBuildSystemPromptOptions } from "../prompts/system-prompt.ts";
import type { ResourceDiagnostic } from "../resources/resource-diagnostics.ts";
import type { SessionManager } from "../session/session-manager.ts";
import { TOOL_TIMEOUTS_MS } from "../tools/timeouts.ts";
import { assertActive, createCommandContext, createContext, createToolContext } from "./runner/context-factory.ts";
import type {
	BeforeAgentStartCombinedResult,
	BeforeAgentStartTrigger,
	BoundaryBaseEvent,
	BoundaryDispatchResult,
	RunnerEmitEvent,
	RunnerEmitResult,
} from "./runner/dispatch/event-types.ts";
import { type DispatchHost, snapshotEventHandlers, toExtensionError } from "./runner/dispatch/handlers.ts";
import {
	emit,
	emitBoundary,
	emitCacheWarmingDecision,
	emitMessageEnd,
	emitToolResult,
} from "./runner/dispatch/lifecycle-events.ts";
import {
	emitBeforeAgentStart,
	emitBeforeProviderHeaders,
	emitBeforeProviderRequest,
	emitContext,
} from "./runner/dispatch/request-events.ts";
import {
	type DiscoveredResourcePaths,
	emitInput,
	emitResourcesDiscover,
} from "./runner/dispatch/resource-and-input-events.ts";
import { emitToolCall, emitUserBash } from "./runner/dispatch/tool-events.ts";
import { noOpUIContext } from "./runner/no-op-ui.ts";
import { bindProviderRegistrations, type ProviderActions } from "./runner/provider-bindings.ts";
import { resolveExtensionShortcuts, resolveRegisteredCommands } from "./runner/registry-queries.ts";
import { createRunnerState, type RunnerState } from "./runner/state.ts";
import { UIPromptTracker } from "./runner/ui-prompt-tracker.ts";
import type {
	BoundaryContextPreview,
	CacheWarmingDecisionEvent,
	EntryRenderer,
	Extension,
	ExtensionActions,
	ExtensionCommandContext,
	ExtensionCommandContextActions,
	ExtensionContext,
	ExtensionContextActions,
	ExtensionError,
	ExtensionFlag,
	ExtensionMode,
	ExtensionRuntime,
	ExtensionShortcut,
	ExtensionToolContext,
	ExtensionUIContext,
	InputEventResult,
	InputSource,
	LoadExtensionsResult,
	MarkdownTransformer,
	MessageEndEvent,
	MessageRenderer,
	ProjectTrustContext,
	ProjectTrustEvent,
	ProjectTrustEventResult,
	RegisteredTool,
	ResolvedCommand,
	ResourcesDiscoverEvent,
	SessionBoundaryDraft,
	SessionShutdownEvent,
	ToolCallEvent,
	ToolCallEventResult,
	ToolRenderers,
	ToolResultEvent,
	ToolResultEventResult,
	UserBashEvent,
	UserBashEventResult,
} from "./types.ts";

export type {
	ForkHandler,
	NavigateTreeHandler,
	NewSessionHandler,
	ReloadHandler,
	ShutdownHandler,
	SwitchSessionHandler,
} from "./runner/state.ts";

export type ExtensionErrorListener = (error: ExtensionError) => void;

/**
 * Helper function to emit session_shutdown event to extensions.
 * Returns true if the event was emitted, false if there were no handlers.
 */
export async function emitSessionShutdownEvent(
	extensionRunner: ExtensionRunner,
	event: SessionShutdownEvent,
): Promise<boolean> {
	if (extensionRunner.hasHandlers("session_shutdown")) {
		await extensionRunner.emit(event);
		return true;
	}
	return false;
}

export async function emitProjectTrustEvent(
	extensionsResult: LoadExtensionsResult,
	event: ProjectTrustEvent,
	ctx: ProjectTrustContext,
): Promise<{ result?: ProjectTrustEventResult; errors: ExtensionError[] }> {
	const errors: ExtensionError[] = [];
	for (const { ext, handlers } of snapshotEventHandlers(extensionsResult.extensions, "project_trust")) {
		// A single extension may register multiple handlers for the same event.
		// The first project_trust handler that returns yes/no wins; undecided falls through.
		for (const handler of handlers) {
			try {
				const handlerResult = (await handler(event, ctx)) as ProjectTrustEventResult;
				if (handlerResult.trusted === "undecided") {
					continue;
				}
				return { result: handlerResult, errors };
			} catch (error) {
				errors.push(toExtensionError(ext.path, event.type, error));
			}
		}
	}
	return { errors };
}

export class ExtensionRunner {
	// Plain property: `getMarkdownTransformers` is also called with a bare `{ extensions }` receiver.
	private extensions: Extension[];
	readonly #s: RunnerState;
	readonly #host: DispatchHost;
	readonly #prompts: UIPromptTracker;
	/** Names a `context` handler that injects unsaved messages into the history (audit finding 20). */
	readonly #cacheBust = new CacheBustTracker();
	/** Registered MCP servers already reported as unhandled. */
	readonly #reportedMcpServers = new Set<string>();
	readonly #errorListeners = new Set<ExtensionErrorListener>();
	#shortcutDiagnostics: ResourceDiagnostic[] = [];
	#commandDiagnostics: ResourceDiagnostic[] = [];
	#toolCallTimeoutMs: number = TOOL_TIMEOUTS_MS.extension_tool_call.defaultMs;

	constructor(
		extensions: Extension[],
		runtime: ExtensionRuntime,
		cwd: string,
		sessionManager: SessionManager,
		modelRegistry: ModelRegistry,
	) {
		this.extensions = extensions;
		const s = createRunnerState(runtime, cwd, sessionManager, modelRegistry);
		this.#s = s;
		// The dispatchers read `extensions` through the host so a replaced list is seen.
		const runner = this;
		this.#host = {
			get extensions() {
				return runner.extensions;
			},
			createContext: () => createContext(s),
			assertActive: () => assertActive(s),
			emitError: (error) => this.emitError(error),
		};
		this.#prompts = new UIPromptTracker((event) => {
			void this.emit(event);
		});
		// A handler still running when its session is replaced must not report into the replacement's UI.
		runtime.reportError = (error) => {
			if (!s.staleMessage) this.emitError(error);
		};
	}

	bindCore(
		actions: ExtensionActions,
		contextActions: ExtensionContextActions,
		providerActions?: ProviderActions,
	): void {
		const s = this.#s;
		const runtime = s.runtime;
		// Copy actions into the shared runtime (all extension APIs reference this)
		runtime.sendMessage = actions.sendMessage;
		runtime.sendUserMessage = actions.sendUserMessage;
		runtime.appendEntry = actions.appendEntry;
		runtime.appendUsage = actions.appendUsage;
		runtime.setSessionName = actions.setSessionName;
		runtime.getSessionName = actions.getSessionName;
		runtime.setLabel = actions.setLabel;
		runtime.getActiveTools = actions.getActiveTools;
		runtime.getAllTools = actions.getAllTools;
		runtime.getSettings = actions.getSettings;
		runtime.setActiveTools = actions.setActiveTools;
		runtime.refreshTools = actions.refreshTools;
		runtime.getCommands = actions.getCommands;
		runtime.setModel = actions.setModel;
		runtime.getThinkingLevel = actions.getThinkingLevel;
		runtime.setThinkingLevel = actions.setThinkingLevel;
		runtime.createContext = () => this.createContext();

		// Context actions (required)
		s.getModel = contextActions.getModel;
		s.getScopedModels = contextActions.getScopedModels;
		s.isIdleFn = contextActions.isIdle;
		s.isProjectTrustedFn = contextActions.isProjectTrusted;
		s.getSignalFn = contextActions.getSignal;
		s.abortFn = contextActions.abort;
		s.hasPendingMessagesFn = contextActions.hasPendingMessages;
		s.shutdownHandler = contextActions.shutdown;
		s.getContextUsageFn = contextActions.getContextUsage;
		s.compactFn = contextActions.compact;
		s.getSystemPromptFn = contextActions.getSystemPrompt;
		s.getSystemPromptOptionsFn =
			contextActions.getSystemPromptOptions ?? (() => normalizeBuildSystemPromptOptions({ cwd: s.cwd }));
		s.executeToolFn = contextActions.executeTool;
		s.getCallableToolsFn = contextActions.getCallableTools ?? (() => []);
		s.completeSideQuestionFn = contextActions.completeSideQuestion;

		// Servers registered from now on reach the extension that connects them right away. Servers
		// registered during loading are read on session_start.
		runtime.mcpServers.setChangeListener(() => {
			void this.emit({ type: "mcp_servers_change", servers: runtime.mcpServers.list() });
			this.reportUnhandledMcpServers();
		});

		bindProviderRegistrations(runtime, s.modelRegistry, providerActions, (error) => this.emitError(error));
	}

	bindCommandContext(actions?: ExtensionCommandContextActions): void {
		const s = this.#s;
		s.waitForIdleFn = actions?.waitForIdle ?? (async () => {});
		s.newSessionHandler = actions?.newSession ?? (async () => ({ cancelled: false }));
		s.forkHandler = actions?.fork ?? (async () => ({ cancelled: false }));
		s.navigateTreeHandler = actions?.navigateTree ?? (async () => ({ cancelled: false }));
		s.switchSessionHandler = actions?.switchSession ?? (async () => ({ cancelled: false }));
		s.reloadHandler = actions?.reload ?? (async () => {});
	}

	setUIContext(uiContext?: ExtensionUIContext, mode: ExtensionMode = "print"): void {
		this.#s.uiContext = uiContext ? this.#prompts.wrap(uiContext) : noOpUIContext;
		this.#s.mode = mode;
	}

	getUIContext(): ExtensionUIContext {
		return this.#s.uiContext;
	}

	hasUI(): boolean {
		return this.#s.uiContext !== noOpUIContext;
	}

	getExtensionPaths(): string[] {
		return this.extensions.map((e) => e.path);
	}

	/** Get all registered tools from all extensions (first registration per name wins). */
	getAllRegisteredTools(): RegisteredTool[] {
		const toolsByName = new Map<string, RegisteredTool>();
		for (const ext of this.extensions) {
			for (const tool of ext.tools.values()) {
				if (!toolsByName.has(tool.definition.name)) {
					toolsByName.set(tool.definition.name, tool);
				}
			}
		}
		return Array.from(toolsByName.values());
	}

	/** Get a tool definition by name. Returns undefined if not found. */
	getToolDefinition(toolName: string): RegisteredTool["definition"] | undefined {
		for (const ext of this.extensions) {
			const tool = ext.tools.get(toolName);
			if (tool) {
				return tool.definition;
			}
		}
		return undefined;
	}

	getFlags(): Map<string, ExtensionFlag> {
		const allFlags = new Map<string, ExtensionFlag>();
		for (const ext of this.extensions) {
			for (const [name, flag] of ext.flags) {
				if (!allFlags.has(name)) {
					allFlags.set(name, flag);
				}
			}
		}
		return allFlags;
	}

	setFlagValue(name: string, value: boolean | string): void {
		this.#s.runtime.flagValues.set(name, value);
	}

	getFlagValues(): Map<string, boolean | string> {
		return new Map(this.#s.runtime.flagValues);
	}

	getShortcuts(resolvedKeybindings: KeybindingsConfig): Map<KeyId, ExtensionShortcut> {
		this.#shortcutDiagnostics = [];
		return resolveExtensionShortcuts(this.extensions, resolvedKeybindings, this.#shortcutDiagnostics, (message) => {
			if (!this.hasUI()) {
				console.warn(message);
			}
		});
	}

	getShortcutDiagnostics(): ResourceDiagnostic[] {
		return this.#shortcutDiagnostics;
	}

	invalidate(
		message = "This extension ctx is stale after session replacement or reload. Do not use a captured Nycode or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
	): void {
		if (!this.#s.staleMessage) {
			this.#s.staleMessage = message;
			this.#s.runtime.invalidate(message);
			// A throwing error listener must not turn the invalidation into an unhandled rejection.
			void this.disposeIsolatedExtensions().catch(() => undefined);
		}
	}

	/** Terminates every isolated worker; a worker that fails to terminate is reported as a `dispose_worker` error. */
	async disposeIsolatedExtensions(): Promise<void> {
		await Promise.all(
			this.extensions.map(async (ext) => {
				if (!ext.disposeWorker) return;
				try {
					await ext.disposeWorker();
				} catch (error) {
					this.emitError(toExtensionError(ext.path, "dispose_worker", error));
				}
			}),
		);
	}

	onError(listener: ExtensionErrorListener): () => void {
		this.#errorListeners.add(listener);
		return () => this.#errorListeners.delete(listener);
	}

	emitError(error: ExtensionError): void {
		for (const listener of this.#errorListeners) {
			listener(error);
		}
	}

	/**
	 * Report registered MCP servers when no extension handles `mcp_servers_change`, which means
	 * nothing connects them (for example when another MCP extension replaced the built-in one).
	 */
	reportUnhandledMcpServers(): void {
		if (this.hasHandlers("mcp_servers_change")) return;
		for (const server of this.#s.runtime.mcpServers.list()) {
			if (this.#reportedMcpServers.has(server.name)) continue;
			this.#reportedMcpServers.add(server.name);
			this.emitError({
				extensionPath: server.extensionPath,
				event: "register_mcp_server",
				error: `MCP server "${server.name}" is registered, but no loaded extension connects MCP servers; another extension may have replaced the built-in MCP support`,
			});
		}
	}

	hasHandlers(eventType: string): boolean {
		for (const ext of this.extensions) {
			const handlers = ext.handlers.get(eventType);
			if (handlers && handlers.length > 0) {
				return true;
			}
		}
		return false;
	}

	getMessageRenderer(customType: string): MessageRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.messageRenderers.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	/** Markdown transformers in extension load order; each one leaves Markdown of unregistered surfaces unchanged. */
	getMarkdownTransformers(): MarkdownTransformer[] {
		return this.extensions.flatMap((ext): MarkdownTransformer[] => {
			if (!ext.markdownTransformer) return [];
			const { transformer, messageTypes } = ext.markdownTransformer;
			return [
				(markdown, context) => (messageTypes.has(context.messageType) ? transformer(markdown, context) : markdown),
			];
		});
	}

	/** Renderers of calls to `toolName`: extension resolvers in load order, then `base`. */
	resolveToolRenderers(toolName: string, base: () => ToolRenderers | undefined): ToolRenderers | undefined {
		const resolvers = this.extensions.flatMap((ext) => ext.toolRenderers ?? []);
		const resolve = (index: number): ToolRenderers | undefined => {
			const resolver = resolvers[index];
			if (resolver === undefined) return base();
			let nextCalled = false;
			return resolver(toolName, () => {
				if (nextCalled) {
					throw new Error("next() called multiple times in tool renderer chain");
				}
				nextCalled = true;
				return resolve(index + 1);
			});
		};
		return resolve(0);
	}

	getEntryRenderer(customType: string): EntryRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.entryRenderers?.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	getModelRegistry(): ModelRegistry {
		return this.#s.modelRegistry;
	}

	getRegisteredCommands(): ResolvedCommand[] {
		this.#commandDiagnostics = [];
		return resolveRegisteredCommands(this.extensions);
	}

	getCommandDiagnostics(): ResourceDiagnostic[] {
		return this.#commandDiagnostics;
	}

	getCommand(name: string): ResolvedCommand | undefined {
		return resolveRegisteredCommands(this.extensions).find((command) => command.invocationName === name);
	}

	/**
	 * Request a graceful shutdown. Called by extension tools and event handlers.
	 * The actual shutdown behavior is provided by the mode via bindExtensions().
	 */
	shutdown(): void {
		this.#s.shutdownHandler();
	}

	getActiveTools(): string[] {
		assertActive(this.#s);
		return this.#s.runtime.getActiveTools();
	}

	/**
	 * Create an ExtensionContext for use in event handlers and tool execution.
	 * Context values are resolved at call time, so changes via bindCore/bindUI are reflected.
	 */
	createContext(): ExtensionContext {
		return createContext(this.#s);
	}

	/**
	 * Create the context for executing the tool call `toolCallId`: the extension context plus
	 * `tools` and `executeTool()`. `signal` is the default signal of nested calls.
	 */
	createToolContext(toolCallId: string, signal: AbortSignal | undefined): ExtensionToolContext {
		return createToolContext(this.#s, toolCallId, signal);
	}

	createCommandContext(): ExtensionCommandContext {
		return createCommandContext(this.#s);
	}

	setToolCallTimeoutMs(timeoutMs: number): void {
		this.#toolCallTimeoutMs = timeoutMs;
	}

	emitBoundary(
		baseEvent: BoundaryBaseEvent,
		buildContext: (entries: SessionBoundaryDraft[]) => BoundaryContextPreview | Promise<BoundaryContextPreview>,
	): Promise<BoundaryDispatchResult> {
		return emitBoundary(this.#host, baseEvent, buildContext);
	}

	emit<TEvent extends RunnerEmitEvent>(event: TEvent): Promise<RunnerEmitResult<TEvent>> {
		return emit(this.#host, event);
	}

	/** Returns the event's own action unless a handler overrides it; the last override wins. */
	emitCacheWarmingDecision(event: CacheWarmingDecisionEvent): Promise<CacheWarmingAction> {
		return emitCacheWarmingDecision(this.#host, event);
	}

	emitMessageEnd(event: MessageEndEvent): Promise<AgentMessage | undefined> {
		return emitMessageEnd(this.#host, event);
	}

	emitToolResult(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
		return emitToolResult(this.#host, event);
	}

	emitToolCall(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
		const prompts = this.#prompts;
		const runner = this;
		return emitToolCall(
			this.#host,
			{
				get timeoutMs() {
					return runner.#toolCallTimeoutMs;
				},
				isUIPromptOpen: () => prompts.isOpen,
			},
			event,
		);
	}

	emitUserBash(event: UserBashEvent): Promise<UserBashEventResult | undefined> {
		return emitUserBash(this.#host, event);
	}

	/**
	 * Run the request-time transforms in two phases. `context` handlers see the conversation
	 * only and Nycode restores the prompt and tool state after each; `context_with_system`
	 * handlers then see the full transcript and their output is used as returned.
	 */
	emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
		return emitContext(this.#host, this.#cacheBust, messages);
	}

	emitBeforeProviderRequest(payload: unknown): Promise<unknown> {
		return emitBeforeProviderRequest(this.#host, payload);
	}

	emitBeforeProviderHeaders(headers: ProviderHeaders): Promise<ProviderHeaders> {
		return emitBeforeProviderHeaders(this.#host, headers);
	}

	emitBeforeAgentStart(
		trigger: BeforeAgentStartTrigger,
		systemPromptOptions: BuildSystemPromptOptions,
	): Promise<BeforeAgentStartCombinedResult> {
		return emitBeforeAgentStart(this.#host, trigger, systemPromptOptions);
	}

	emitResourcesDiscover(cwd: string, reason: ResourcesDiscoverEvent["reason"]): Promise<DiscoveredResourcePaths> {
		return emitResourcesDiscover(this.#host, cwd, reason);
	}

	/** Emit input event. Transforms chain, "handled" short-circuits. */
	emitInput(
		text: string,
		images: ImageContent[] | undefined,
		source: InputSource,
		streamingBehavior?: "steer" | "followUp",
	): Promise<InputEventResult> {
		return emitInput(this.#host, text, images, source, streamingBehavior);
	}
}
