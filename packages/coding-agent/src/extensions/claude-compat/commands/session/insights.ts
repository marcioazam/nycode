/** /insights e /recap (determinísticos, sem modelo). */
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import type { SessionEntry } from "../../../../core/session/session-manager.ts";
import { getTotalSessionUsage } from "../../../../core/session/usage-totals.ts";

export type InsightsContext = Pick<ExtensionCommandContext, "ui"> & {
	sessionManager: {
		getBranch(): readonly SessionEntry[];
		getEntries?(): readonly SessionEntry[];
	};
};

interface Msg {
	role: string;
	content: unknown;
}

function messages(ctx: InsightsContext): Msg[] {
	const out: Msg[] = [];
	for (const e of ctx.sessionManager.getBranch()) {
		if (e.type !== "message") continue;
		const role: unknown = Reflect.get(e.message, "role");
		const content: unknown = Reflect.get(e.message, "content");
		out.push({ role: typeof role === "string" ? role : "?", content });
	}
	return out;
}

function contentParts(content: unknown): { type?: string; text?: string; name?: string }[] {
	if (!Array.isArray(content)) return [];
	const out: { type?: string; text?: string; name?: string }[] = [];
	for (const item of content) {
		if (!item || typeof item !== "object") continue;
		const type: unknown = Reflect.get(item, "type");
		const text: unknown = Reflect.get(item, "text");
		const name: unknown = Reflect.get(item, "name");
		out.push({
			...(typeof type === "string" ? { type } : {}),
			...(typeof text === "string" ? { text } : {}),
			...(typeof name === "string" ? { name } : {}),
		});
	}
	return out;
}

const textOf = (m: Msg): string =>
	typeof m.content === "string"
		? m.content
		: contentParts(m.content)
				.filter((p) => p.type === "text")
				.map((p) => p.text ?? "")
				.join(" ");

export function insightsText(ctx: InsightsContext): string {
	const ms = messages(ctx);
	if (!ms.length) return "Sessão vazia: sem dados para insights.";
	const roles = new Map<string, number>();
	const tools = new Map<string, number>();
	const rawEntries = ctx.sessionManager.getEntries?.();
	const allEntries = rawEntries && rawEntries.length > 0 ? rawEntries : ctx.sessionManager.getBranch();
	const totals = getTotalSessionUsage(allEntries);
	for (const m of ms) {
		roles.set(m.role, (roles.get(m.role) ?? 0) + 1);
		for (const p of contentParts(m.content))
			if (p.type === "toolCall" && p.name) tools.set(p.name, (tools.get(p.name) ?? 0) + 1);
	}
	const input = totals.input;
	const output = totals.output;
	const cost = totals.cost;
	const top =
		[...tools]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 8)
			.map(([n, c]) => `${n}×${c}`)
			.join(", ") || "nenhuma";
	return [
		`Insights da sessão atual (ramo ativo, ${ms.length} mensagens):`,
		`  papéis: ${[...roles].map(([r, c]) => `${r}=${c}`).join(" ")}`,
		`  ferramentas: ${top}`,
		`  tokens: entrada ${input}, saída ${output}; custo ≈ $${cost.toFixed(4)}`,
	].join("\n");
}

export function recapText(ctx: InsightsContext): string {
	const ms = messages(ctx);
	const users = ms
		.filter((m) => m.role === "user")
		.map(textOf)
		.filter(Boolean);
	if (!users.length) return "Nada a resumir ainda.";
	const last = [...ms].reverse().find((m) => m.role === "assistant");
	const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);
	return [
		"Recap (extraído do histórico, sem modelo):",
		...users.slice(-5).map((u, i) => `  ${users.length - Math.min(5, users.length) + i + 1}. ${clip(u, 100)}`),
		last ? `  Última resposta: ${clip(textOf(last), 160)}` : "",
	]
		.filter(Boolean)
		.join("\n");
}

export interface InsightsRegisterAPI {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: InsightsContext) => Promise<void> },
	): void;
}

export function registerInsights(nycode: InsightsRegisterAPI): void {
	nycode.registerCommand("insights", {
		description: "Estatísticas locais da sessão atual",
		handler: async (_a, ctx) => ctx.ui.notify(insightsText(ctx), "info"),
	});
	nycode.registerCommand("recap", {
		description: "Resumo determinístico dos últimos pedidos da sessão",
		handler: async (_a, ctx) => ctx.ui.notify(recapText(ctx), "info"),
	});
}
