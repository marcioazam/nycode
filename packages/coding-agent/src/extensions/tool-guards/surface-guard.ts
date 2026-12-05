// A subagent started under experimental.subagentV2 with a brief that declares `## Allowed edit surfaces` gets those
// globs in its env; its edit/write calls outside them are refused here. Inert in every other process.
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { editSurfaces, surfaceRefusal } from "../../core/subagent/surfaces.ts";

export function registerSurfaceGuard(nycode: ExtensionAPI): void {
	const globs = editSurfaces();
	if (!globs) return;
	nycode.on("tool_call", (event, ctx) => {
		const reason = surfaceRefusal(event.toolName, (event.input as { path?: unknown }).path, ctx.cwd, globs);
		return reason ? { block: true, reason } : undefined;
	});
}
