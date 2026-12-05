import * as bundledNycodeAgentCore from "@nycode/agent-core";
import * as bundledNycodeAiModels from "@nycode/ai/models";
import * as bundledNycodeAiOauth from "@nycode/ai/oauth";
import * as bundledNycodeAiProviders from "@nycode/ai/providers/all";
import * as bundledNycodeTui from "@nycode/tui";
import * as bundledTypebox from "typebox";
import * as bundledTypeboxCompile from "typebox/compile";
import * as bundledTypeboxValue from "typebox/value";
import * as bundledNycodeAiExtensionView from "../nycode-ai-extension-view.ts";

/**
 * Modules available to extensions in source and compiled binary runtimes.
 *
 * `@nycode/coding-agent` is absent here on purpose: the package index re-exports the
 * modules that load extensions, so importing it here is an import cycle. The process
 * entry points (`cli.ts`, `rpc-entry.ts`) call {@link registerCodingAgentVirtualModule}
 * before any extension loads; jiti reads this object only when an extension requires the
 * specifier, which is always later.
 */
export const VIRTUAL_MODULES: Record<string, unknown> = {
	typebox: bundledTypebox,
	"typebox/compile": bundledTypeboxCompile,
	"typebox/value": bundledTypeboxValue,
	"@sinclair/typebox": bundledTypebox,
	"@sinclair/typebox/compile": bundledTypeboxCompile,
	"@sinclair/typebox/value": bundledTypeboxValue,
	"@nycode/agent-core": bundledNycodeAgentCore,
	"@nycode/tui": bundledNycodeTui,
	// Extensions resolve the nycode-ai root to the compat entrypoint (a strict
	// superset of the core entrypoint) plus TypeBox's Type, Static and TSchema:
	// existing extensions using the old global API and nycode-ai's former TypeBox
	// re-exports keep working.
	"@nycode/ai": bundledNycodeAiExtensionView,
	"@nycode/ai/compat": bundledNycodeAiExtensionView,
	"@nycode/ai/models": bundledNycodeAiModels,
	"@nycode/ai/oauth": bundledNycodeAiOauth,
	"@nycode/ai/providers/all": bundledNycodeAiProviders,
};

/**
 * Give extensions importing `@nycode/coding-agent` the package's own module namespace,
 * so they share one instance with the host instead of loading a second copy. Only the
 * process entry points call this: the namespace object can only be obtained by importing
 * the package index, and every module inside the index's graph would recreate the cycle.
 */
export function registerCodingAgentVirtualModule(codingAgentNamespace: unknown): void {
	VIRTUAL_MODULES["@nycode/coding-agent"] = codingAgentNamespace;
}
