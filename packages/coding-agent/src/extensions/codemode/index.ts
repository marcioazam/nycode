/**
 * The `codemode` tool as an extension. The CLI loads it as a built-in extension; SDK users
 * add `createCodemodeExtension()` to their extension factories.
 *
 * `codemode` is registered inactive. Activate it with `--tools`, the `defaultTools` setting, or
 * `setActiveTools()`; the MCP extension activates it when MCP tools are only reachable from scripts.
 */

import type { ExtensionAPI, ExtensionFactory } from "../../core/extensions/types.ts";
import { SETTINGS_DEFAULTS } from "../../core/settings/settings-defaults.ts";
import type { CodemodeMode } from "../../core/settings/settings-manager.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { createCodemodeToolDefinition } from "./tool.ts";

export interface CodemodeExtensionOptions {
	/** Overrides the `codemode.mode` setting. */
	mode?: CodemodeMode;
	/** Overrides the `codemode.inlineBudget` setting. */
	inlineBudget?: number;
	/** Expose the model catalog and classifiers to scripts as `models`. Default: `true`. */
	models?: boolean;
}

function readMode(nycode: ExtensionAPI): CodemodeMode {
	return nycode.getSettings().codemode?.mode === "only" ? "only" : SETTINGS_DEFAULTS.codemode.mode;
}

function readInlineBudget(nycode: ExtensionAPI): number | undefined {
	const budget = nycode.getSettings().codemode?.inlineBudget;
	return typeof budget === "number" && Number.isFinite(budget) && budget >= 0 ? budget : undefined;
}

export function createCodemodeExtension(options: CodemodeExtensionOptions = {}): ExtensionFactory {
	return (nycode) => {
		const register = (payloads: boolean) =>
			nycode.registerTool({
				...createCodemodeToolDefinition({
					payloads,
					appendEntry: (customType, data) => nycode.appendEntry(customType, data),
					models: options.models ?? true,
					getToolNamespace: (name) => nycode.getAllTools().find((tool) => tool.name === name)?.namespace,
					getToolGuidelines: () =>
						new Map(nycode.getAllTools().map((tool) => [tool.name, tool.promptGuidelines ?? []] as const)),
					getMode: () => options.mode ?? readMode(nycode),
					getInlineBudget: () => options.inlineBudget ?? readInlineBudget(nycode),
				}),
				defaultActive: false,
			});
		register(false);
		// experimental.codemodeV2 changes the schema, and settings are readable only once the session starts.
		let payloads = false;
		nycode.on("session_start", () => {
			const on = experimentalEnabled(nycode.getSettings(), process.env, "codemodeV2");
			if (on === payloads) return;
			payloads = on;
			register(on);
		});
	};
}

export default createCodemodeExtension();
