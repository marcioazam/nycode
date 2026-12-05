// Built-in `/accounts` command and provider registration for extra accounts and opt-in pools.
// Spec: docs/specs/0012-accounts.md
import { dirname, join } from "node:path";
import type { Provider } from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import type { ModelRegistry } from "../../core/models/model-registry.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";
import { accountNumber, aliasProvider, canLogin } from "./alias.ts";
import {
	ACCOUNTS_EVENT,
	type Accounts,
	labelProblem,
	type Meta,
	nextAccountId,
	readAccounts,
	resolveRef,
	writeAccounts,
} from "./config.ts";
import { POOL_SUFFIX, poolProvider } from "./pool.ts";
import { readState } from "./state.ts";

const USAGE =
	"Uso: /accounts [list] | add <provider> [nome] | remove <conta> | rename <conta> <nome|-> | enable|disable <conta> | pool on|off <provider>";
/** Typed by the user to accept the pooling terms-of-service risk (no interactive prompt: works in every mode). */
const TOS_FLAG = "--aceito-tos";
/** Bases whose accounts another extension registers; this one only edits the file and announces the change. */
const EXTERNAL: Record<string, (accounts: Accounts) => string[]> = {
	devin: (cfg) => cfg.devin ?? [],
	"antigravity-acp": (accounts) => accounts["antigravity-acp"] ?? [],
};

export function accounts(nycode: ExtensionAPI, builtins: readonly Provider[], path: string): void {
	const byId = new Map(builtins.map((p) => [p.id, p]));
	const registered = new Map<string, string>(); // alias -> base, Core bases only
	const pending: string[] = [];
	let registry: ModelRegistry | undefined;
	const statePath = join(dirname(path), "multi-accounts-state.json");
	const pools = new Set<string>(); // bases whose <base>-pool is registered

	const idsOf = (base: string, cfg: Accounts): string[] => EXTERNAL[base]?.(cfg) ?? cfg[base] ?? [];

	/** Why `base` cannot take extra accounts here, or undefined when it can. */
	const refusal = (base: string): string | undefined => {
		if (EXTERNAL[base]) return undefined;
		const shape = byId.get(base);
		// Other extension providers may keep the account outside auth.json, where an alias would share it.
		if (!shape)
			return `"${base}" não é um provider de login do Core, devin nem antigravity-acp; só esses aceitam contas extras com segurança`;
		if (!canLogin(shape)) return `${base} não tem /login (só credencial de ambiente)`;
		return undefined;
	};

	const current = (base: string) => (): Provider => {
		const provider = registry?.getProvider(base) ?? byId.get(base);
		if (!provider) throw new Error(`multi-accounts: provider ${base} is not loaded`);
		return provider;
	};

	const register = (base: string, alias: string): void => {
		if (EXTERNAL[base]) {
			nycode.events.emit(ACCOUNTS_EVENT, { action: "add", base, id: alias });
			return;
		}
		const shape = byId.get(base);
		if (!shape) throw new Error(`multi-accounts: provider ${base} is not loaded`);
		nycode.registerProvider(aliasProvider(shape, alias, current(base)));
		registered.set(alias, base);
	};

	const registerPool = (base: string): void => {
		const shape = byId.get(base);
		if (!shape) throw new Error(`multi-accounts: provider ${base} is not loaded`);
		nycode.registerProvider(
			poolProvider(shape, current(base), {
				members: () => {
					const { accounts: cfg, meta } = readAccounts(path);
					return [base, ...(cfg[base] ?? [])].filter((id) => !meta.disabled.includes(id));
				},
				registry: () => {
					if (!registry) throw new Error("the pool needs a session (model registry not ready)");
					return registry;
				},
				statePath,
				now: Date.now,
			}),
		);
		pools.add(base);
	};

	const load = readAccounts(path);
	pending.push(...load.problems);
	for (const [base, ids] of Object.entries(load.accounts)) {
		const why = refusal(base);
		if (why) {
			pending.push(why);
			continue;
		}
		if (EXTERNAL[base]) continue; // registered by its own extension at load
		for (const id of ids) {
			if (byId.has(id)) pending.push(`${id} já é um provider do Core; conta ignorada`);
			else register(base, id);
		}
	}
	for (const base of load.meta.pools) {
		if (EXTERNAL[base] || refusal(base) || byId.has(`${base}${POOL_SUFFIX}`))
			pending.push(`pool de ${base} ignorado: só providers de login do Core`);
		else registerPool(base);
	}

	nycode.on("session_start", (_event, ctx) => {
		registry = ctx.modelRegistry;
		// Again with the live registry, so the catalogs come from the effective base (remote catalog, models.json).
		for (const [alias, base] of registered) register(base, alias);
		for (const base of pools) registerPool(base);
		for (const message of pending.splice(0)) {
			ctx.ui.notify(`multi-accounts: ${sanitizarTextoPlano(message)}`, "warning");
		}
	});

	const status = (ctx: ExtensionContext, id: string): string => {
		const s = ctx.modelRegistry.getProviderAuthStatus(id);
		if (!s.configured) return "sem login";
		return s.source === "stored" ? "conectada" : `configurada (${s.label ?? s.source})`;
	};

	/** Bases shown and addressable: valid bases in the file or referenced by $meta (pool, disabled, label). */
	const basesOf = (cfg: Accounts, meta: Meta): string[] =>
		[...new Set([...Object.keys(cfg), ...meta.pools, ...meta.disabled, ...Object.keys(meta.labels)])].filter(
			(base) => !refusal(base),
		);

	const describe = (
		ctx: ExtensionContext,
		base: string,
		id: string,
		meta: Meta,
		cooldowns: Record<string, number>,
	): string => {
		const until = cooldowns[id];
		const parts = [
			id === base ? "principal" : "",
			status(ctx, id),
			meta.disabled.includes(id) ? "desativada" : "",
			until
				? `em cooldown até ${new Date(until).toLocaleString("pt-BR", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}`
				: "",
		];
		const label = meta.labels[id] ? ` [${meta.labels[id]}]` : "";
		return `${id}${label} (${parts.filter(Boolean).join(", ")})`;
	};

	const list = (ctx: ExtensionContext): string => {
		const { accounts: cfg, meta } = readAccounts(path);
		const { cooldowns } = readState(statePath, Date.now());
		const bases = basesOf(cfg, meta);
		if (bases.length === 0)
			return "Nenhuma conta extra. Crie com /accounts add <provider> (ex.: /accounts add anthropic).";
		const lines = bases.map((base) => {
			const ids = [base, ...idsOf(base, cfg)];
			const pool = meta.pools.includes(base) ? ` · pool ${base}-pool ligado` : "";
			return `${base}: ${ids.map((id) => describe(ctx, base, id, meta, cooldowns)).join(", ")}${pool}`;
		});
		return lines.join("\n");
	};

	/** The file as it is now (another session may have changed it); refuses to rewrite one with problems: data loss. */
	const editable = (): { accounts: Accounts; meta: Meta } => {
		const { accounts: cfg, meta, problems } = readAccounts(path);
		if (problems.length > 0) throw new Error(`Corrija ${path} antes: ${problems.join("; ")}`);
		return { accounts: cfg, meta };
	};

	/** The account `ref` (id or label) names, with its base; exact id wins over labels, throws when none or several. */
	const account = (ref: string, cfg: Accounts, meta: Meta): { base: string; id: string; ids: string[] } => {
		const entries = [...new Set([...basesOf(cfg, meta), ...Object.keys(EXTERNAL)])].map((base) => ({
			base,
			ids: [base, ...idsOf(base, cfg)],
		}));
		const exact = entries.find(({ ids }) => ids.includes(ref));
		if (exact) return { base: exact.base, id: ref, ids: exact.ids };
		const hits = entries.flatMap(({ base, ids }) => resolveRef(ref, ids, meta).map((id) => ({ base, id, ids })));
		const [hit] = hits;
		if (!hit) throw new Error(`${ref} não é uma conta (veja /accounts)`);
		if (hits.length > 1)
			throw new Error(`${ref} nomeia várias contas (${hits.map((h) => h.id).join(", ")}); use o id`);
		return hit;
	};

	const knownBases = [...byId.keys(), ...Object.keys(EXTERNAL)];
	/** A label that is any account, future account, or pool id would make that id ambiguous in /accounts. */
	const idLike = (ctx: ExtensionContext, label: string): boolean =>
		label === "-" ||
		!!ctx.modelRegistry.getProvider(label) ||
		knownBases.some((b) => b === label || label === `${b}${POOL_SUFFIX}` || accountNumber(b, label) !== undefined);

	const add = (ctx: ExtensionContext, base: string, label?: string): string => {
		const why = refusal(base);
		if (why) throw new Error(why);
		const { accounts: cfg, meta } = editable();
		const ids = idsOf(base, cfg);
		const id = nextAccountId(
			base,
			{ [base]: ids },
			(candidate) => byId.has(candidate) || !!ctx.modelRegistry.getProvider(candidate),
		);
		if (label) {
			const problem = idLike(ctx, label)
				? `"${label}" parece um id de conta`
				: labelProblem(base, id, label, [base, ...ids, id], meta);
			if (problem) throw new Error(problem);
			meta.labels[id] = label;
		}
		cfg[base] = [...ids, id];
		writeAccounts(path, cfg, meta);
		register(base, id);
		const model = ctx.modelRegistry.getProvider(base)?.getModels()[0]?.id ?? byId.get(base)?.getModels()[0]?.id;
		return [
			`Conta ${id}${label ? ` [${label}]` : ""} criada.`,
			`Agora rode /login ${id}. No navegador, entre com a OUTRA conta (janela anônima ou outro perfil), ou use o método de colar o código.`,
			`Modelos: ${id}/<modelo>, ex.: /model ${id}/${model ?? "<modelo>"}`,
		].join("\n");
	};

	const remove = (ctx: ExtensionContext, ref: string): string => {
		const { accounts: cfg, meta } = editable();
		const { base, id } = account(ref, cfg, meta);
		if (id === base) throw new Error(`${id} é a conta principal; para tirá-la do pool use /accounts disable ${id}`);
		if (ctx.modelRegistry.getProviderAuthStatus(id).source === "stored") {
			throw new Error(`${id} ainda tem credencial salva. Rode /logout ${id} e depois /accounts remove ${id}.`);
		}
		const rest = idsOf(base, cfg).filter((alias) => alias !== id);
		// An external base keeps an empty list: absent means its default accounts.
		if (rest.length > 0 || EXTERNAL[base]) cfg[base] = rest;
		else delete cfg[base];
		delete meta.labels[id];
		meta.disabled = meta.disabled.filter((other) => other !== id);
		writeAccounts(path, cfg, meta);
		if (EXTERNAL[base]) nycode.events.emit(ACCOUNTS_EVENT, { action: "remove", base, id });
		else {
			nycode.unregisterProvider(id);
			registered.delete(id);
		}
		return `Conta ${id} removida.`;
	};

	const rename = (ctx: ExtensionContext, ref: string, label: string): string => {
		const { accounts: cfg, meta } = editable();
		const { base, id, ids } = account(ref, cfg, meta);
		if (label === "-") delete meta.labels[id];
		else {
			const problem = idLike(ctx, label)
				? `"${label}" parece um id de conta`
				: labelProblem(base, id, label, ids, meta);
			if (problem) throw new Error(problem);
			meta.labels[id] = label;
		}
		writeAccounts(path, cfg, meta);
		return label === "-" ? `${id} ficou sem nome.` : `${id} agora se chama ${label}.`;
	};

	const toggle = (ref: string, enable: boolean): string => {
		const { accounts: cfg, meta } = editable();
		const { id } = account(ref, cfg, meta);
		meta.disabled = enable ? meta.disabled.filter((other) => other !== id) : [...new Set([...meta.disabled, id])];
		writeAccounts(path, cfg, meta);
		return enable
			? `${id} ativada.`
			: `${id} desativada: fora do pool e dos subagentes (ainda usável como /model ${id}/…).`;
	};

	const pool = (state: string, base: string, flag?: string): string => {
		if (state !== "on" && state !== "off") throw new Error(USAGE);
		if (EXTERNAL[base] || refusal(base)) throw new Error(`pool só para providers de login do Core (${base} não é)`);
		if (state === "on" && flag !== TOS_FLAG) {
			throw new Error(
				`Aviso: juntar contas de assinatura para contornar limites de uso pode violar os termos do provedor ` +
					`(Anthropic, Google) e levar a bloqueio das contas. Para ligar mesmo assim: /accounts pool on ${base} ${TOS_FLAG}`,
			);
		}
		if (byId.has(`${base}${POOL_SUFFIX}`)) throw new Error(`${base}${POOL_SUFFIX} já é um provider do Core`);
		const { accounts: cfg, meta } = editable();
		meta.pools = state === "on" ? [...new Set([...meta.pools, base])] : meta.pools.filter((b) => b !== base);
		writeAccounts(path, cfg, meta);
		if (state === "on" && !pools.has(base)) registerPool(base);
		if (state === "off" && pools.delete(base)) nycode.unregisterProvider(`${base}${POOL_SUFFIX}`);
		return state === "on"
			? `Pool ${base}-pool ligado: use /model ${base}-pool/<modelo>. Ordem: a do arquivo; contas desativadas ficam de fora.`
			: `Pool ${base}-pool desligado.`;
	};

	nycode.registerCommand("accounts", {
		description:
			"Contas por provider de login: list | add <provider> [nome] | remove|rename|enable|disable <conta> | pool on|off <provider>",
		getArgumentCompletions: (prefix) => {
			const { accounts: cfg, meta } = readAccounts(path);
			const bases = basesOf(cfg, meta);
			const refs = [
				...bases.flatMap((b) => [b, ...idsOf(b, cfg)]),
				...Object.keys(EXTERNAL).flatMap((b) => idsOf(b, cfg)),
			];
			const extras = [...registered.keys(), ...Object.keys(EXTERNAL).flatMap((b) => idsOf(b, cfg))];
			const loginBases = builtins.filter((p) => canLogin(p)).map((p) => p.id);
			const options = [
				"list",
				...loginBases.map((id) => `add ${id}`),
				...Object.keys(EXTERNAL).map((base) => `add ${base}`),
				...extras.map((id) => `remove ${id}`),
				...[...new Set(refs)].flatMap((id) => [
					`rename ${id}`,
					`${meta.disabled.includes(id) ? "enable" : "disable"} ${id}`,
				]),
				...bases.filter((b) => !EXTERNAL[b]).flatMap((b) => [`pool on ${b}`, `pool off ${b}`]),
			];
			const items = options.filter((o) => o.startsWith(prefix)).map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const [action = "list", a, b, c, ...more] = args.trim().split(/\s+/).filter(Boolean);
			try {
				let message: string;
				if (more.length > 0) throw new Error(USAGE);
				else if (action === "list" && !a) message = list(ctx);
				else if (action === "add" && a && !c) message = add(ctx, a, b);
				else if (action === "remove" && a && !b) message = remove(ctx, a);
				else if (action === "rename" && a && b && !c) message = rename(ctx, a, b);
				else if ((action === "enable" || action === "disable") && a && !b) message = toggle(a, action === "enable");
				else if (action === "pool" && a && b) message = pool(a, b, c);
				else throw new Error(USAGE);
				ctx.ui.notify(message, "info");
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			}
		},
	});
}
