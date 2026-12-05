// Extension factory and inline extension descriptors.

import type { ExtensionAPI } from "../api.ts";

/** Extension factory function type. Supports both sync and async initialization, and optional disposer return. */
export type ExtensionFactory = (nycode: ExtensionAPI) => void | (() => void) | Promise<void> | Promise<() => void>;

export type InlineExtension =
	| ExtensionFactory
	| {
			/**
			 * Display name shown as `<inline:name>` in the startup Extensions list and errors. With
			 * `builtin`, the extension is named `builtin:name` in errors and diagnostics.
			 */
			name: string;
			factory: ExtensionFactory;
			/** Omit this extension from the startup Extensions list. */
			hidden?: boolean;
			/**
			 * Leave this extension out when another extension registers a tool, command, or flag with a
			 * name it registers during loading, instead of reporting a conflict. The CLI's built-in MCP,
			 * codemode, and tool search extensions use it, so for example an MCP extension that registers
			 * `/mcp` replaces the built-in MCP support. The factory still runs, so it should only register
			 * tools, commands, flags, and event handlers.
			 */
			replaceable?: boolean;
			/**
			 * Supply the code of the `builtin:<name>` extension instead of loading as an inline extension.
			 * `builtin:<name>` is an extension resource like a file: it loads by default, `nycode config` lists
			 * it, `-builtin:<name>` in the `extensions` setting and `--no-extensions` disable it, and
			 * `-e builtin:<name>` loads it explicitly. It is hidden from the startup Extensions list and
			 * loads after project trust is resolved, so it cannot handle `project_trust`. The CLI's built-in
			 * extensions use it.
			 */
			builtin?: boolean;
			/**
			 * With `builtin`, set `false` to ship the extension off: it does not load until the user turns it
			 * on, with `-e builtin:<name>` or a `builtin:<name>` or `+builtin:<name>` entry in the `extensions`
			 * setting (project settings override user settings). Omitted or `true` loads it by default.
			 */
			enabledByDefault?: boolean;
	  };
