// experimental.contentGuards wiring: text from read and web_fetch is scanned for content aimed at the model (an
// advisory is appended), and a write that would wipe most of a curated document is stopped (a confirmation in the TUI
// lets it through; without a UI it stays blocked). The checks are in core/content-safety/.
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { contentAdvisory, scanUntrustedContent } from "../../core/content-safety/scan.ts";
import { shrinkVerdict } from "../../core/content-safety/shrink.ts";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";

const SCANNED = new Set(["read", "web_fetch"]);

export function registerContentGuards(nycode: ExtensionAPI): void {
	let on = false;
	nycode.on("session_start", () => {
		on = experimentalEnabled(nycode.getSettings(), process.env, "contentGuards");
	});

	nycode.on("tool_result", (event) => {
		if (!on || !SCANNED.has(event.toolName) || event.isError) return undefined;
		const text = event.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
		const advisory = contentAdvisory(event.toolName, scanUntrustedContent(text));
		return advisory ? { content: [...event.content, { type: "text" as const, text: advisory }] } : undefined;
	});

	nycode.on("tool_call", async (event, ctx) => {
		if (!on || event.toolName !== "write") return undefined;
		const input = event.input as { path?: unknown; content?: unknown };
		if (typeof input.path !== "string" || typeof input.content !== "string") return undefined;
		const absolute = resolve(ctx.cwd, input.path);
		const existing = await readFile(absolute, "utf8").catch(() => undefined);
		const verdict = shrinkVerdict(relative(ctx.cwd, absolute), existing, input.content);
		if (verdict.kind === "ok") return undefined;
		if (ctx.hasUI && (await ctx.ui.confirm("Overwrite most of a curated document?", verdict.reason)))
			return undefined;
		return { block: true, reason: verdict.reason };
	});
}
