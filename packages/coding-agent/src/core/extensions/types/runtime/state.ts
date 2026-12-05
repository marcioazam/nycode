// Shared runtime state of the loader and runner, and extension errors.

import type { Provider } from "@nycode/ai";
import type { McpServerRegistry } from "../../../mcp/mcp-servers.ts";
import type { VirtualModelDefinition } from "../../../models/virtual-models.ts";
import type { ExtensionContext } from "../context.ts";
import type { ProviderConfig } from "../provider-config.ts";
import type { ExtensionActions } from "./actions.ts";

/**
 * Shared state created by loader, used during registration and runtime.
 * Contains flag values (defaults set during registration, CLI values set after).
 */
export interface ExtensionRuntimeState {
	flagValues: Map<string, boolean | string>;
	/** Legacy provider-config registrations queued during extension loading, processed when runner binds. */
	pendingProviderRegistrations: Array<{ name: string; config: ProviderConfig; extensionPath: string }>;
	/** Native nycode-ai provider registrations queued during extension loading, processed when runner binds. */
	pendingNativeProviderRegistrations: Array<{ provider: Provider; extensionPath: string }>;
	/** Virtual model registrations queued during extension loading, processed when runner binds. */
	pendingVirtualModelRegistrations: Array<{ definition: VirtualModelDefinition; extensionPath: string }>;
	/** Create an extension context. Throws before the runner binds. */
	createContext: () => ExtensionContext;
	/** Throws when this extension instance is stale after runtime replacement. */
	assertActive: () => void;
	/** Marks this extension instance as stale after runtime replacement or reload. */
	invalidate: (message?: string) => void;
	/** Retain an event-bus subscription until this runtime is invalidated. */
	trackEventBusSubscription: (unsubscribe: () => void) => () => void;
	/**
	 * Report an error thrown by a `nycode.events` handler. Dropped before the runner exists; the runner
	 * replaces this to call its emitError() until the runner is invalidated.
	 */
	reportError: (error: ExtensionError) => void;
	/**
	 * Register or unregister a provider.
	 *
	 * Before bindCore(): queues registrations / removes from queue.
	 * After bindCore(): calls ModelRegistry directly for immediate effect.
	 */
	registerProvider: (name: string, config: ProviderConfig, extensionPath?: string) => void;
	registerNativeProvider: (provider: Provider, extensionPath?: string) => void;
	unregisterProvider: (name: string, extensionPath?: string) => void;
	/** Servers registered with `nycode.registerMcpServer()`. */
	mcpServers: McpServerRegistry;
	registerVirtualModel: (definition: VirtualModelDefinition, extensionPath?: string) => void;
	unregisterVirtualModel: (provider: string, id: string) => void;
}

/**
 * Full runtime = state + actions.
 * Created by loader with throwing action stubs, completed by runner.initialize().
 */
export interface ExtensionRuntime extends ExtensionRuntimeState, ExtensionActions {}

// ============================================================================
// Extension Error
// ============================================================================

export interface ExtensionError {
	extensionPath: string;
	event: string;
	error: string;
	stack?: string;
}
