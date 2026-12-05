/**
 * experimental.gptPrompt (OpenCode audit, finding 16): a base prompt written for GPT models.
 *
 * With the flag on and a GPT model, `before_agent_start` replaces Nycode's default instructions (preamble, tools,
 * rules, docs) through `replaceDefaultInstructions`; every dynamic section (mcp_servers, project_context, skills,
 * cwd, ...) is kept. Flag off, another model, or a prompt already custom (SYSTEM.md, output style): nothing changes.
 * Rollback: turn the flag off or delete this directory.
 */
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { replaceDefaultInstructions } from "../_shared/commands/prompt-options.ts";
import { gptBasePrompt } from "./gpt-prompt.ts";

const RESPONSES_APIS: ReadonlySet<string> = new Set([
	"openai-responses",
	"openai-codex-responses",
	"azure-openai-responses",
]);

/** True for GPT models: an id starting with `gpt-` or one of the OpenAI Responses APIs. */
export function isGptModel(model: { id: string; api: string }): boolean {
	return model.id.startsWith("gpt-") || RESPONSES_APIS.has(model.api);
}

export default function gptBasePromptExtension(nycode: ExtensionAPI) {
	nycode.on("before_agent_start", (event, ctx) => {
		if (!ctx.model || !isGptModel(ctx.model)) return;
		if (!experimentalEnabled(nycode.getSettings(), process.env, "gptPrompt")) return;
		// A prompt forced earlier in the chain stays: it returns false and the default stays too.
		replaceDefaultInstructions(event, gptBasePrompt());
	});
}
