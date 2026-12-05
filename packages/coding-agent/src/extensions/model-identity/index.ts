/**
 * experimental.modelIdentity (OpenCode audit, finding 20): tells the model which `provider/id` it runs as.
 *
 * With the flag on, `before_agent_start` adds the dynamic section `model`. Dynamic sections render after the
 * dynamic boundary, so the static (cached) prefix is untouched, and a model switch changes only this section.
 * Flag off: nothing is added. Rollback: flag off or delete this directory.
 */
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { addPromptSection } from "../_shared/commands/prompt-options.ts";

export default function modelIdentityExtension(nycode: ExtensionAPI) {
	nycode.on("before_agent_start", (event, ctx) => {
		if (!ctx.model || !experimentalEnabled(nycode.getSettings(), process.env, "modelIdentity")) return;
		addPromptSection(event, "model", `You are running as the model ${ctx.model.provider}/${ctx.model.id}.`);
	});
}
