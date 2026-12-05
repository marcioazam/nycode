// What a loaded extension registered, and the result of loading.

import type { AutocompleteItem, KeyId } from "@nycode/tui";
import type { SourceInfo } from "../../../resources/source-info.ts";
import type { ExtensionCommandContext, ExtensionContext } from "../context.ts";
import type { ExtensionOrigin, ExtensionTier } from "../origin-and-policy.ts";
import type { EntryRenderer, MarkdownTransformerRegistration, MessageRenderer } from "../rendering.ts";
import type { ToolDefinition, ToolRendererResolver } from "../tool-definition.ts";
import type { ExtensionRuntime } from "./state.ts";

// ============================================================================
// Command Registration
// ============================================================================

export interface RegisteredCommand {
	name: string;
	sourceInfo: SourceInfo;
	description?: string;
	getArgumentCompletions?: (argumentPrefix: string) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
	handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

export interface ResolvedCommand extends RegisteredCommand {
	invocationName: string;
}

// ============================================================================
// Loaded Extension Types
// ============================================================================

export interface RegisteredTool {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
}

export interface ExtensionFlag {
	name: string;
	description?: string;
	type: "boolean" | "string";
	default?: boolean | string;
	extensionPath: string;
}

export interface ExtensionShortcut {
	shortcut: KeyId;
	description?: string;
	/** The keybinding id this shortcut implements (see registerShortcut). */
	keybinding?: string;
	handler: (ctx: ExtensionContext) => Promise<void> | void;
	extensionPath: string;
}

export type HandlerFn = (...args: unknown[]) => Promise<unknown>;

/** Loaded extension with all registered items. */
export interface Extension {
	path: string;
	resolvedPath: string;
	hidden?: boolean;
	/** See {@link InlineExtension}. */
	replaceable?: boolean;
	/** Authority tier assigned by the host loader (`prepend`..`core`). Defaults to `"builtin"` when omitted. */
	tier?: ExtensionTier;
	/** Host-stamped origin metadata for anti-spoofing and auditing. */
	origin?: ExtensionOrigin;
	/** Disposes an isolated worker backing this extension, if any. */
	disposeWorker?: () => Promise<void>;
	sourceInfo: SourceInfo;
	handlers: Map<string, HandlerFn[]>;
	tools: Map<string, RegisteredTool>;
	messageRenderers: Map<string, MessageRenderer>;
	toolRenderers?: ToolRendererResolver[];
	markdownTransformer?: MarkdownTransformerRegistration;
	entryRenderers?: Map<string, EntryRenderer>;
	commands: Map<string, RegisteredCommand>;
	flags: Map<string, ExtensionFlag>;
	shortcuts: Map<KeyId, ExtensionShortcut>;
}

/** Result of loading extensions. */
export interface LoadExtensionsResult {
	extensions: Extension[];
	errors: Array<{ path: string; error: string }>;
	warnings?: Array<{ path: string; warning: string }>;
	/** Shared runtime - actions are throwing stubs until runner.initialize() */
	runtime: ExtensionRuntime;
}
