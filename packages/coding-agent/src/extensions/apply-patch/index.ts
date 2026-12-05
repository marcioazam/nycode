/**
 * apply_patch (OpenCode audit finding 17), experimental.applyPatch (NYCODE_EXP_APPLY_PATCH), off by default until the
 * edit-format eval shows it pays. On GPT-5 and later models, which are trained on the `*** Begin Patch` format, the
 * `apply_patch` tool stands in for `edit` and `write` when both are active; other models keep them. With the flag off nothing is registered.
 */

import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { createApplyPatchTool } from "./tool.ts";

const TOOL = "apply_patch";
const REPLACED = ["edit", "write"];

/** Whether the model is GPT-5 or later. `gpt-oss` and `chatgpt-4o` do not match; `openai/gpt-5.1-codex` does. */
export function usesPatchFormat(modelId: string | undefined): boolean {
	const major = modelId ? /\bgpt-(\d+)/i.exec(modelId)?.[1] : undefined;
	return major !== undefined && Number(major) >= 5;
}

export default function applyPatchExtension(
	nycode: ExtensionAPI,
	env: Record<string, string | undefined> = process.env,
): void {
	let registered = false;
	// The tools the swap took out of the active set, put back when a model without the patch format is selected.
	let replaced: string[] = [];

	/** Swap or restore the tools for `modelId`. Never adds write ability to a set that lacks edit or write (plan mode, edit-only agents). */
	const sync = (modelId: string | undefined): void => {
		const active = nycode.getActiveTools();
		if (usesPatchFormat(modelId)) {
			// apply_patch also creates, moves and deletes files: it stands in only for a set that already has both
			// edit and write, so an edit-only agent never gains those powers.
			const removed = active.filter((name) => REPLACED.includes(name));
			if (removed.length < REPLACED.length || active.includes(TOOL)) return;
			replaced = removed;
			nycode.setActiveTools([...active.filter((name) => !REPLACED.includes(name)), TOOL]);
		} else if (active.includes(TOOL)) {
			const restored = replaced.filter((name) => !active.includes(name));
			nycode.setActiveTools([...active.filter((name) => name !== TOOL), ...restored]);
			replaced = [];
		}
	};

	nycode.on("session_start", (_event, ctx) => {
		if (!experimentalEnabled(nycode.getSettings(), env, "applyPatch")) return;
		if (!registered) {
			registered = true;
			nycode.registerTool(createApplyPatchTool());
		}
		sync(ctx.model?.id);
	});

	nycode.on("model_select", (event) => {
		if (registered) sync(event.model.id);
	});
}
