// Optional model and thinking level per plan phase (settings `plan.profiles.planning|executing`), for example a deep
// model to plan and a faster one to execute. The pre-plan choice is saved when a profile first applies and restored at
// the end, unless the user picked a model or level by hand meanwhile: a deliberate choice is never overwritten. Off
// when no profile is set. Project settings reach here only for a trusted project (the settings loader's rule).
import type { Api, Model } from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext } from "../extensions/types.ts";
import type { PhaseProfileOverride, PhaseProfileSettings } from "../settings/settings-nycode.ts";
import type { PlanPhase } from "./framing.ts";

type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

type ProfileApi = Pick<ExtensionAPI, "setModel" | "getThinkingLevel" | "setThinkingLevel" | "on">;

/** Applies the phase profiles; `settings` is read at each transition so a settings change applies on the next one. */
export function createPhaseProfiles(nycode: ProfileApi, settings: () => PhaseProfileSettings) {
	let saved: { model: Model<Api> | undefined; thinking: ThinkingLevel } | undefined;
	let manual = false;
	let applying = false;
	const byUser = () => {
		if (!applying && saved) manual = true;
	};
	nycode.on("model_select", (event) => {
		if (event.source !== "restore") byUser();
	});
	nycode.on("thinking_level_select", byUser);

	async function apply(override: PhaseProfileOverride, ctx: ExtensionContext): Promise<void> {
		applying = true;
		try {
			const [provider, ...rest] = (override.model ?? "").split("/");
			const model = provider && rest.length > 0 ? ctx.modelRegistry.find(provider, rest.join("/")) : undefined;
			if (override.model && !model) ctx.ui.notify(`Plan profile: model ${override.model} not found`, "warning");
			if (model) await nycode.setModel(model);
			if (override.thinking) nycode.setThinkingLevel(override.thinking);
		} finally {
			applying = false;
		}
	}

	return {
		/** Moves to `phase`: applies its profile, or restores the pre-plan choice when the plan ends. */
		async enter(phase: PlanPhase, ctx: ExtensionContext): Promise<void> {
			if (phase === "idle") {
				const restore = saved;
				saved = undefined;
				const keep = manual;
				manual = false;
				if (!restore || keep) return;
				await apply(
					{
						...(restore.model ? { model: `${restore.model.provider}/${restore.model.id}` } : {}),
						thinking: restore.thinking,
					},
					ctx,
				);
				return;
			}
			const override = settings()[phase];
			if (!override || manual) return;
			saved ??= { model: ctx.model, thinking: nycode.getThinkingLevel() };
			await apply(override, ctx);
		},
	};
}
