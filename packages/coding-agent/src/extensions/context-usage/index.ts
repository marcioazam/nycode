/**
 * Context Usage Command
 *
 * Claude Code's `/context` reports how much of the model's context window the session occupies. `/context` shows the
 * used, window and free tokens, an estimate per category (breakdown.ts) and a proportional map (usage-map.ts) scaled to
 * the window (`/context window`, the default) or to what is used (`/context fit`). `/context injections` lists the
 * prompt sections and, once asked, what other extensions change in the provider payload (capture.ts). No tool, prompt
 * text or token is added for the model.
 */

import { join } from "node:path";
import { Type } from "typebox";
import { getAgentDir } from "../../config.ts";
import { type CategoryUsage, contextCategories, usedTokens } from "../../core/context-usage/breakdown.ts";
import { formatInjections, promptSections, SnapshotStore } from "../../core/context-usage/capture.ts";
import { mapLegend, mapScale, type UsageMapMode, usageMap } from "../../core/context-usage/usage-map.ts";
import type { ContextUsage, ExtensionAPI, ExtensionCommandContext } from "../../core/extensions/types.ts";
import { SessionSearchIndex } from "../../core/session/session-search.ts";
import { SETTINGS_DEFAULTS } from "../../core/settings/settings-defaults.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";

const fmt = (n: number): string => n.toLocaleString("en-US");
const MAP_WIDTH = 40;

/** The categories of `ctx`'s session now. */
export function estimateContextBreakdown(
	ctx: Pick<ExtensionCommandContext, "getSystemPrompt" | "sessionManager">,
	nycode: Pick<ExtensionAPI, "getAllTools" | "getActiveTools" | "getSettings">,
): CategoryUsage[] {
	const reserve = nycode.getSettings().compaction?.reserveTokens ?? SETTINGS_DEFAULTS.compaction.reserveTokens;
	return contextCategories(
		ctx.getSystemPrompt() || "",
		nycode.getAllTools(),
		nycode.getActiveTools(),
		ctx.sessionManager.buildSessionProjection().messages,
		reserve,
	);
}

function appendBreakdownLines(
	lines: string[],
	categories: readonly CategoryUsage[],
	window: number,
	mode: UsageMapMode,
): void {
	for (const c of categories) if (c.tokens > 0) lines.push(`  ${c.label}: ${fmt(c.tokens)} tokens`);
	const scale = mapScale(mode, usedTokens(categories), window);
	lines.push(`  Map (${mode}): ${usageMap(categories, scale, MAP_WIDTH)}`, `  Legend: ${mapLegend(categories)}`);
}

/** The breakdown text for a usage snapshot, or a friendly line when there is none.
 * `tokens` is null right after a compaction (before the next response recounts), so
 * that case reports a recalculating state instead of a bogus zero. */
export function formatContextUsage(
	usage: ContextUsage | undefined,
	modelWindow?: number,
	categories?: readonly CategoryUsage[],
	mode: UsageMapMode = "window",
): string {
	const window = usage?.contextWindow || modelWindow || 0;
	if (!usage && !categories) {
		return "Context usage is not available yet. It appears once the model has responded (and resets right after a compaction).";
	}
	if (usage && usage.tokens === null) {
		const tail = window > 0 ? ` Window: ${fmt(window)} tokens.` : "";
		return `Context usage: recalculating the token count (e.g. right after a compaction).${tail}`;
	}
	const estimated = categories ? usedTokens(categories) : 0;
	const tokens = usage?.tokens ? usage.tokens : estimated;
	const percent = window > 0 ? (tokens / window) * 100 : (usage?.percent ?? null);
	const percentSuffix = percent === null ? "" : ` (${percent.toFixed(1)}%)`;
	const lines = ["Context usage", `  Used:   ${fmt(tokens)} tokens${percentSuffix}`];
	if (window > 0) {
		lines.push(`  Window: ${fmt(window)} tokens`, `  Free:   ${fmt(Math.max(window - tokens, 0))} tokens`);
	}
	if (categories) appendBreakdownLines(lines, categories, window, mode);
	return lines.join("\n");
}

const SearchParams = Type.Object({
	query: Type.String({ description: "Words to look for in earlier sessions of this project" }),
	limit: Type.Optional(Type.Number({ description: "Most hits to return (default 10, max 50)" })),
});

/**
 * experimental.sessionSearch (Achado 15): a deferred `session_search` tool, so it costs no prompt tokens
 * until tool search loads it. Registered at session start once the setting is readable.
 */
function registerSessionSearch(nycode: ExtensionAPI): void {
	let registered = false;
	let index: SessionSearchIndex | undefined;
	nycode.on("session_start", () => {
		if (registered || !experimentalEnabled(nycode.getSettings(), process.env, "sessionSearch")) return;
		registered = true;
		nycode.registerTool({
			name: "session_search",
			label: "Session search",
			description:
				"Full-text search over the user and assistant messages of earlier sessions in this project's session directory. Returns ranked snippets with the session file and entry id.",
			parameters: SearchParams,
			exposure: "deferred",
			async execute(_id, params, _signal, _onUpdate, ctx) {
				index ??= new SessionSearchIndex(join(getAgentDir(), "cache", "session-index.sqlite"));
				const hits = index.search(ctx.sessionManager.getSessionDir(), params.query, params.limit ?? 10);
				const text = hits.length
					? hits.map((hit) => `${hit.sessionFile}#${hit.entryId} (${hit.role}): ${hit.snippet}`).join("\n")
					: "No matches in earlier sessions.";
				return { content: [{ type: "text" as const, text }], details: {} };
			},
		});
	});
	nycode.on("session_shutdown", () => {
		index?.close();
		index = undefined;
	});
}

export default function contextUsageExtension(nycode: ExtensionAPI) {
	registerSessionSearch(nycode);
	const store = new SnapshotStore();
	// Observe only: measures sizes once armed by /context injections and never returns a replacement payload.
	nycode.on("before_provider_request", (event, ctx) => {
		store.capture(ctx.model?.api ?? "unknown", ctx.model?.id ?? "unknown", event.payload);
		return undefined;
	});
	nycode.on("session_shutdown", () => store.clear());
	nycode.registerCommand("context", {
		description: "Show how much of the model context window this session is using (/context [window|fit|injections])",
		getArgumentCompletions: (prefix) =>
			["window", "fit", "injections"]
				.filter((v) => v.startsWith(prefix.trim()))
				.map((v) => ({ value: v, label: v })),
		handler: async (
			args,
			ctx,
		) => /* NOSONAR typescript:S7503 - Nycode types a command handler as returning Promise<void> */ {
			const arg = args.trim().toLowerCase();
			if (arg === "injections") {
				store.arm();
				const sections = promptSections(ctx.sessionManager.buildSessionProjection().messages);
				ctx.ui.notify(formatInjections(sections, store), "info");
				return;
			}
			if (arg !== "" && arg !== "usage" && arg !== "window" && arg !== "fit") {
				ctx.ui.notify("Usage: /context [window|fit|injections]", "error");
				return;
			}
			const categories = estimateContextBreakdown(ctx, nycode);
			const mode: UsageMapMode = arg === "fit" ? "fit" : "window";
			ctx.ui.notify(formatContextUsage(ctx.getContextUsage(), ctx.model?.contextWindow, categories, mode), "info");
		},
	});
}
