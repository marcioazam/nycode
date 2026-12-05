import type { Provider, Usage } from "@nycode/ai";
import { mcpNamespace } from "@nycode/mcp";
import type { KeyId } from "@nycode/tui";
import type { EventBus } from "../../event-bus.ts";
import type { ExecOptions } from "../../exec/exec.ts";
import { execCommand } from "../../exec/exec.ts";
import { type McpServerConfig, type RegisteredMcpServer, validateMcpServerConfig } from "../../mcp/mcp-servers.ts";
import type { ModelRouteRequest, VirtualModelDefinition } from "../../models/virtual-models.ts";
import { ManagedTimers } from "../managed-timers.ts";
import type { HandlerFn } from "../types/runtime/registrations.ts";
import type {
	EntryRenderer,
	Extension,
	ExtensionAPI,
	ExtensionContext,
	ExtensionFlag,
	ExtensionRuntime,
	ExtensionShortcut,
	ExtensionVirtualModel,
	MarkdownMessageType,
	MarkdownTransformer,
	MarkdownTransformerOptions,
	MessageRenderer,
	ProviderConfig,
	RegisteredCommand,
	ToolDefinition,
	ToolRendererResolver,
	UsageRecord,
} from "../types.ts";

/**
 * Create the ExtensionAPI for an extension.
 * Registration methods write to the extension object.
 * Action methods delegate to the shared runtime.
 */
const DEFAULT_MARKDOWN_MESSAGE_TYPES: readonly MarkdownMessageType[] = ["user", "assistant", "assistant-thinking"];

export function createExtensionAPI(
	extension: Extension,
	runtime: ExtensionRuntime,
	cwd: string,
	eventBus: EventBus,
): { api: ExtensionAPI; commit: () => void; discard: () => void } {
	const pendingFlagValues = new Map<string, boolean | string>();
	const pendingMcpServers = new Map<string, RegisteredMcpServer | null>();
	const pendingRuntimeChanges: Array<() => void> = [];
	const loadingUnsubscribers: Array<() => void> = [];
	let state: "loading" | "active" | "failed" = "loading";
	const assertActive = () => {
		if (state === "failed") {
			throw new Error(`Extension "${extension.path}" failed to load and its API is no longer active.`);
		}
		runtime.assertActive();
	};
	const applyRuntimeChange = (change: () => void) => {
		if (state === "loading") pendingRuntimeChanges.push(change);
		else change();
	};
	const getEffectiveMcpServer = (name: string): RegisteredMcpServer | undefined =>
		pendingMcpServers.has(name) ? (pendingMcpServers.get(name) ?? undefined) : runtime.mcpServers.get(name);
	const listEffectiveMcpServers = (): RegisteredMcpServer[] => {
		const servers = runtime.mcpServers.list().filter((server) => !pendingMcpServers.has(server.name));
		for (const server of pendingMcpServers.values()) {
			if (server) servers.push(server);
		}
		return servers;
	};
	const clearPending = () => {
		pendingFlagValues.clear();
		pendingMcpServers.clear();
		pendingRuntimeChanges.length = 0;
		loadingUnsubscribers.length = 0;
	};

	let timers: ManagedTimers | undefined;
	const api = {
		get timers(): ManagedTimers {
			if (!timers) {
				const owned = new ManagedTimers();
				// Registered on the extension directly: the timers must be cleared even when the first
				// access happens after loading, and their cleanup is not a user handler to report.
				const list = extension.handlers.get("session_shutdown") ?? [];
				list.push(async () => owned.clearAll());
				extension.handlers.set("session_shutdown", list);
				timers = owned;
			}
			return timers;
		},

		// Registration methods - write to extension
		on(event: string, handler: HandlerFn): () => void {
			assertActive();
			const registeredHandler: HandlerFn = (...args) => handler(...args);
			const list = extension.handlers.get(event) ?? [];
			list.push(registeredHandler);
			extension.handlers.set(event, list);

			return () => {
				const handlers = extension.handlers.get(event);
				if (!handlers) return;
				const handlerIndex = handlers.indexOf(registeredHandler);
				if (handlerIndex === -1) return;
				handlers.splice(handlerIndex, 1);
				if (handlers.length === 0) extension.handlers.delete(event);
			};
		},

		registerTool(tool: ToolDefinition): () => void {
			assertActive();
			if (typeof tool.parameters !== "object" || tool.parameters === null || Array.isArray(tool.parameters)) {
				throw new Error(
					`Tool "${tool.name}" registered by extension "${extension.path}" must define an object parameter schema.`,
				);
			}
			const registered = { definition: tool, sourceInfo: extension.sourceInfo };
			extension.tools.set(tool.name, registered);
			runtime.refreshTools();
			// A disposer must not remove a later registration of the same name.
			return () => {
				if (extension.tools.get(tool.name) === registered) api.unregisterTool(tool.name);
			};
		},

		unregisterTool(name: string): boolean {
			assertActive();
			const deleted = extension.tools.delete(name);
			if (deleted) {
				runtime.refreshTools();
			}
			return deleted;
		},

		registerCommand(name: string, options: Omit<RegisteredCommand, "name" | "sourceInfo">): () => void {
			assertActive();
			if (typeof name !== "string" || name.length === 0) {
				throw new Error(
					`Command registered by extension "${extension.path}" must have a non-empty string name. Use nycode.registerCommand("name", { description, handler }).`,
				);
			}
			if (typeof options?.handler !== "function") {
				throw new Error(`Command "/${name}" registered by extension "${extension.path}" must define handler().`);
			}
			// Host-stamped fields come last so a caller's options cannot spoof them.
			const registered: RegisteredCommand = { ...options, name, sourceInfo: extension.sourceInfo };
			extension.commands.set(name, registered);
			return () => {
				if (extension.commands.get(name) === registered) api.unregisterCommand(name);
			};
		},

		unregisterCommand(name: string): boolean {
			assertActive();
			return extension.commands.delete(name);
		},

		registerShortcut(
			shortcut: KeyId,
			options: {
				description?: string;
				keybinding?: string;
				handler: (ctx: ExtensionContext) => Promise<void> | void;
			},
		): () => void {
			assertActive();
			const registered: ExtensionShortcut = { ...options, shortcut, extensionPath: extension.path };
			extension.shortcuts.set(shortcut, registered);
			return () => {
				if (extension.shortcuts.get(shortcut) === registered) api.unregisterShortcut(shortcut);
			};
		},

		unregisterShortcut(shortcut: KeyId): boolean {
			assertActive();
			return extension.shortcuts.delete(shortcut);
		},

		registerFlag(
			name: string,
			options: { description?: string; type: "boolean" | "string"; default?: boolean | string },
		): () => void {
			assertActive();
			if (options.default !== undefined && typeof options.default !== options.type) {
				throw new Error(
					`Invalid default for flag "${name}": expected ${options.type}, got ${typeof options.default}`,
				);
			}
			const registered: ExtensionFlag = { ...options, name, extensionPath: extension.path };
			extension.flags.set(name, registered);
			if (options.default !== undefined && !runtime.flagValues.has(name)) {
				if (state === "loading") {
					if (!pendingFlagValues.has(name)) pendingFlagValues.set(name, options.default);
				} else {
					runtime.flagValues.set(name, options.default);
				}
			}
			return () => {
				if (extension.flags.get(name) === registered) api.unregisterFlag(name);
			};
		},

		unregisterFlag(name: string): boolean {
			assertActive();
			const deleted = extension.flags.delete(name);
			if (deleted) {
				pendingFlagValues.delete(name);
				runtime.flagValues.delete(name);
			}
			return deleted;
		},

		registerMessageRenderer<T>(customType: string, renderer: MessageRenderer<T>): void {
			assertActive();
			extension.messageRenderers.set(customType, renderer as MessageRenderer);
		},

		registerMarkdownTransformer(transformer: MarkdownTransformer, options?: MarkdownTransformerOptions): void {
			assertActive();
			extension.markdownTransformer = {
				transformer,
				messageTypes: new Set(options?.messageTypes ?? DEFAULT_MARKDOWN_MESSAGE_TYPES),
			};
		},

		registerEntryRenderer<T>(customType: string, renderer: EntryRenderer<T>): void {
			assertActive();
			extension.entryRenderers ??= new Map();
			extension.entryRenderers.set(customType, renderer as EntryRenderer);
		},

		registerToolRenderer(resolver: ToolRendererResolver): void {
			assertActive();
			extension.toolRenderers ??= [];
			extension.toolRenderers.push(resolver);
		},

		// Flag access - checks extension registered it, reads from runtime
		getFlag(name: string): boolean | string | undefined {
			assertActive();
			if (!extension.flags.has(name)) return undefined;
			return runtime.flagValues.has(name) ? runtime.flagValues.get(name) : pendingFlagValues.get(name);
		},

		// Action methods - delegate to shared runtime
		sendMessage(message, options): void {
			assertActive();
			runtime.sendMessage(message, options);
		},

		sendUserMessage(content, options): void {
			assertActive();
			runtime.sendUserMessage(content, options);
		},

		appendEntry(customType: string, data?: unknown): void {
			assertActive();
			runtime.appendEntry(customType, data);
		},

		appendUsage(
			recordOrKind: UsageRecord | string,
			provider?: string,
			model?: string,
			usage?: Usage,
			note?: string,
		): void {
			assertActive();
			if (typeof recordOrKind === "string") {
				if (provider === undefined || model === undefined || usage === undefined) return;
				runtime.appendUsage({
					kind: recordOrKind,
					provider,
					model,
					usage,
					...(note !== undefined ? { note } : {}),
				});
				return;
			}
			runtime.appendUsage(recordOrKind);
		},

		setSessionName(name: string, options?: { source?: "auto" | "user" }): void {
			assertActive();
			runtime.setSessionName(name, options);
		},

		getSessionName(): string | undefined {
			assertActive();
			return runtime.getSessionName();
		},

		setLabel(entryId: string, label: string | undefined): void {
			assertActive();
			runtime.setLabel(entryId, label);
		},

		exec(command: string, args: string[], options?: ExecOptions) {
			assertActive();
			return execCommand(command, args, options?.cwd ?? cwd, options);
		},

		getActiveTools(): string[] {
			assertActive();
			return runtime.getActiveTools();
		},

		getAllTools() {
			assertActive();
			return runtime.getAllTools();
		},

		getSettings() {
			assertActive();
			return runtime.getSettings();
		},

		setActiveTools(toolNames: string[]): void {
			assertActive();
			runtime.setActiveTools(toolNames);
		},

		getCommands() {
			assertActive();
			return runtime.getCommands();
		},

		setModel(model) {
			assertActive();
			return runtime.setModel(model);
		},

		getThinkingLevel() {
			assertActive();
			return runtime.getThinkingLevel();
		},

		setThinkingLevel(level) {
			assertActive();
			runtime.setThinkingLevel(level);
		},

		registerProvider(providerOrName: Provider | string, config?: ProviderConfig) {
			assertActive();
			if (typeof providerOrName === "string") {
				if (!config) throw new Error("Provider config is required when registering by name");
				applyRuntimeChange(() => runtime.registerProvider(providerOrName, config, extension.path));
				return;
			}
			applyRuntimeChange(() => runtime.registerNativeProvider(providerOrName, extension.path));
		},

		unregisterProvider(name: string) {
			assertActive();
			applyRuntimeChange(() => runtime.unregisterProvider(name, extension.path));
		},

		registerMcpServer(name: string, config: McpServerConfig) {
			assertActive();
			const validated = validateMcpServerConfig(name, config);
			if (typeof validated === "string") {
				throw new Error(`Invalid MCP server registered by extension "${extension.path}": ${validated}`);
			}
			const owner = getEffectiveMcpServer(name)?.extensionPath;
			if (owner !== undefined && owner !== extension.path) {
				throw new Error(`MCP server "${name}" is already registered by extension "${owner}"`);
			}
			// Names that differ only in `-` and `_` would share a namespace.
			const clash = listEffectiveMcpServers().find(
				(server) => server.name !== name && mcpNamespace(server.name) === mcpNamespace(name),
			);
			if (clash) throw new Error(`MCP server "${name}" conflicts with registered server "${clash.name}"`);
			const server = { name, config: structuredClone(validated), extensionPath: extension.path };
			if (state === "loading") pendingMcpServers.set(name, server);
			applyRuntimeChange(() => runtime.mcpServers.register(server));
		},

		unregisterMcpServer(name: string) {
			assertActive();
			if (state === "loading" && getEffectiveMcpServer(name)?.extensionPath === extension.path) {
				pendingMcpServers.set(name, null);
			}
			applyRuntimeChange(() => runtime.mcpServers.unregister(name, extension.path));
		},

		getMcpServers() {
			assertActive();
			return runtime.mcpServers.list();
		},

		registerVirtualModel<TState>(model: ExtensionVirtualModel<TState>) {
			assertActive();
			// Routing runs after the runner binds, so the context is created per request. The state
			// comes from the session branch that this router wrote.
			const definition: VirtualModelDefinition = {
				...model,
				route: (request) => model.route(request as ModelRouteRequest<TState>, runtime.createContext()),
			};
			applyRuntimeChange(() => runtime.registerVirtualModel(definition, extension.path));
		},

		unregisterVirtualModel(provider: string, id: string) {
			assertActive();
			applyRuntimeChange(() => runtime.unregisterVirtualModel(provider, id));
		},

		events: {
			emit(channel, data) {
				assertActive();
				eventBus.emit(channel, data);
			},
			on(channel, handler) {
				assertActive();
				// Report a throwing handler like other extension errors. The event bus would print it with
				// console.error, which draws over the interactive TUI (#11264).
				const reportingHandler = async (data: unknown) => {
					try {
						await handler(data);
					} catch (error) {
						runtime.reportError({
							extensionPath: extension.path,
							event: `events:${channel}`,
							error: error instanceof Error ? error.message : String(error),
							...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
						});
					}
				};
				const unsubscribe = runtime.trackEventBusSubscription(eventBus.on(channel, reportingHandler));
				if (state === "loading") loadingUnsubscribers.push(unsubscribe);
				return unsubscribe;
			},
		},
	} as ExtensionAPI;

	return {
		api,
		commit: () => {
			if (state !== "loading") return;
			runtime.assertActive();
			for (const [name, value] of pendingFlagValues) {
				if (!runtime.flagValues.has(name)) runtime.flagValues.set(name, value);
			}
			for (const apply of pendingRuntimeChanges) apply();
			state = "active";
			clearPending();
		},
		discard: () => {
			if (state !== "loading") return;
			state = "failed";
			for (const unsubscribe of loadingUnsubscribers) unsubscribe();
			clearPending();
		},
	};
}
