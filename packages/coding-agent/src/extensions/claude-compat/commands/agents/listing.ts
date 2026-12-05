/** /list-agents (/peers): agentes definidos + subagentes em execução (fleet do Nycode); /stop: interrompe a execução atual, e com `agents` os subagentes desta sessão. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import { discoverAgents } from "../../../subagent/registry/agents.ts";
import { stopAgents } from "../../fleet.ts";

export interface AgentDef {
	name: string;
	description: string;
	model?: string;
}

/** Frontmatter simples (`chave: valor` entre `---`); sem avaliar nada do arquivo. */
export function readAgentDefs(dir: string): AgentDef[] {
	if (!existsSync(dir)) return [];
	const out: AgentDef[] = [];
	for (const f of readdirSync(dir)
		.filter((x) => x.endsWith(".md"))
		.sort()) {
		let raw: string;
		try {
			raw = readFileSync(join(dir, f), "utf8");
		} catch {
			continue;
		}
		const m = /^---\n([\s\S]*?)\n---/.exec(raw);
		const get = (k: string) =>
			// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- k is a fixed frontmatter key from the call sites below
			new RegExp(`^${k}:\\s*(.+)$`, "m")
				.exec(m?.[1] ?? "")?.[1]
				?.trim()
				.replace(/^["']|["']$/g, "");
		const model = get("model");
		out.push({
			name: get("name") ?? f.replace(/\.md$/, ""),
			description: (get("description") ?? "").slice(0, 90),
			...(model === undefined ? {} : { model }),
		});
	}
	return out;
}

export interface ListingCommandContext {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	cwd: string;
	isIdle(): boolean;
	abort(): void;
}
type Ctx = Pick<ListingCommandContext, "ui" | "cwd">;
export interface Fleet {
	list(): unknown[];
}

export function listAgentsText(defs: AgentDef[], fleet: Fleet | undefined): string {
	const rows = fleet ? fleet.list() : undefined;
	const live =
		rows === undefined
			? "subagentes em execução: controle indisponível nesta sessão"
			: rows.length
				? `subagentes em execução (${rows.length}):\n${rows.map((r) => `  ${JSON.stringify(pick(r))}`).join("\n")}`
				: "subagentes em execução: nenhum";
	return [
		`Agentes definidos (${defs.length}):`,
		...defs.map((d) => `  ${d.name}${d.model ? ` [${d.model}]` : ""} — ${d.description}`),
		live,
	].join("\n");
}
const pick = (r: unknown): Record<string, unknown> => {
	if (!r || typeof r !== "object") return {};
	const out: Record<string, unknown> = {};
	for (const k of ["id", "agent", "name", "status", "task"]) {
		if (!Object.hasOwn(r, k)) continue;
		const v: unknown = Reflect.get(r, k);
		out[k] = typeof v === "string" ? v.slice(0, 80) : v;
	}
	return out;
};

function currentFleet(): Fleet | undefined {
	const holder: unknown = Reflect.get(globalThis, Symbol.for("nycode.fleet.source"));
	if (!holder || typeof holder !== "object") return undefined;
	const source: unknown = Reflect.get(holder, "source");
	if (!source || typeof source !== "object") return undefined;
	const list: unknown = Reflect.get(source, "list");
	if (typeof list !== "function") return undefined;
	return {
		list: () => {
			const rows: unknown = Reflect.apply(list, source, []);
			return Array.isArray(rows) ? rows : [];
		},
	};
}

/** The agents the subagent tool resolves from `cwd` (embedded, plugin, user and project), same precedence. */
function resolvedAgentDefs(cwd: string): AgentDef[] {
	return discoverAgents(cwd, "both")
		.agents.map((a) => ({
			name: a.name,
			description: a.description.slice(0, 90),
			...(a.model === undefined ? {} : { model: a.model }),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ListingRegisterAPI {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: ListingCommandContext) => Promise<void> },
	): void;
}

/** `defsDir` pins one directory (tests); by default the list follows the subagent registry. */
export function registerListing(nycode: ListingRegisterAPI, defsDir?: string): void {
	for (const n of ["list-agents", "peers"])
		nycode.registerCommand(n, {
			description: "Lista agentes definidos e subagentes em execução",
			handler: async (_a, ctx: Ctx) =>
				ctx.ui.notify(
					listAgentsText(defsDir ? readAgentDefs(defsDir) : resolvedAgentDefs(ctx.cwd), currentFleet()),
					"info",
				),
		});
	nycode.registerCommand("stop", {
		description: "Interrompe a execução atual do agente; `/stop agents` também cancela os subagentes desta sessão",
		handler: async (args, ctx) => {
			const a = args.trim();
			if (a && a !== "agents") return ctx.ui.notify("Uso: /stop | /stop agents", "error");
			const notes: string[] = [];
			if (!ctx.isIdle()) {
				ctx.abort();
				notes.push("execução atual interrompida");
			}
			if (a === "agents") {
				try {
					const r = stopAgents();
					notes.push(`subagentes cancelados: ${r.stopped}${r.refused ? ` (recusados: ${r.refused})` : ""}`);
				} catch (e) {
					notes.push(e instanceof Error ? e.message : String(e));
				}
			}
			ctx.ui.notify(notes.length ? notes.join("; ") : "Nada em execução.", "info");
		},
	});
}
