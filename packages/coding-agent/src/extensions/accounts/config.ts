// Extra accounts per login provider (<agentDir>/multi-accounts.json) and optional "$meta" (labels, disabled accounts,
// pooled bases). v1 keys stay unchanged because other readers (antigravity-acp, devin-accounts) read them directly.
// Spec: docs/specs/0012-accounts.md
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "../../config.ts";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";
import { accountNumber } from "./alias.ts";

export type Accounts = Record<string, string[]>;
/** labels: account id (base or extra) -> label; disabled: ids left out of pools and subagents; pools: bases pooled. */
export type Meta = { labels: Record<string, string>; disabled: string[]; pools: string[] };
export const META_KEY = "$meta";
export const emptyMeta = (): Meta => ({ labels: {}, disabled: [], pools: [] });
const LABEL = /^[a-z0-9._-]{1,32}$/;

export const accountsConfigPath = (): string => join(getAgentDir(), "multi-accounts.json");

const strings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((v) => typeof v === "string");

const META_KEYS = new Set(["labels", "disabled", "pools"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** "$meta" validated; a malformed or unknown part is dropped and reported (the file is then never rewritten). */
function readMeta(raw: unknown, problems: string[]): Meta {
	const meta = emptyMeta();
	if (raw === undefined) return meta;
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		problems.push(`${META_KEY} must be an object`);
		return meta;
	}
	const record = raw as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!META_KEYS.has(key)) problems.push(`${META_KEY}.${key} is unknown`);
	}
	const { labels, disabled, pools } = record;
	if (labels !== undefined) {
		if (typeof labels !== "object" || labels === null || Array.isArray(labels))
			problems.push(`${META_KEY}.labels must be an object`);
		else
			for (const [id, label] of Object.entries(labels)) {
				if (FORBIDDEN_KEYS.has(id)) {
					problems.push(`${META_KEY}.labels.${id}: reserved key is not allowed`);
					continue;
				}
				if (typeof label === "string" && LABEL.test(label)) meta.labels[id] = label;
				else problems.push(`${META_KEY}.labels.${id}: "${String(label)}" is not a label ([a-z0-9._-], 1-32)`);
			}
	}
	if (disabled !== undefined) {
		if (strings(disabled)) meta.disabled = [...new Set(disabled)];
		else problems.push(`${META_KEY}.disabled must be a list of account ids`);
	}
	if (pools !== undefined) {
		if (strings(pools)) meta.pools = [...new Set(pools)];
		else problems.push(`${META_KEY}.pools must be a list of providers`);
	}
	return meta;
}

/** Reads and validates the file: an absent file is no accounts; a malformed entry is dropped and reported. */
export function readAccounts(path: string): { accounts: Accounts; meta: Meta; problems: string[] } {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { accounts: {}, meta: emptyMeta(), problems: [] };
		const message = error instanceof Error ? error.message : String(error);
		return {
			accounts: {},
			meta: emptyMeta(),
			problems: [`${path} is not valid JSON; no extra accounts loaded (${message})`],
		};
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return {
			accounts: {},
			meta: emptyMeta(),
			problems: [`${path} must be an object such as {"anthropic": ["anthropic2"]}`],
		};
	}
	const accounts: Accounts = {};
	const problems: string[] = [];
	for (const [base, ids] of Object.entries(raw)) {
		if (base === META_KEY) continue;
		if (FORBIDDEN_KEYS.has(base)) {
			problems.push(`${base}: reserved key is not allowed`);
			continue;
		}
		if (!Array.isArray(ids)) {
			problems.push(`${base}: expected a list of account ids`);
			continue;
		}
		const valid: string[] = [];
		for (const id of new Set(ids)) {
			if (typeof id === "string" && accountNumber(base, id) !== undefined) valid.push(id);
			else problems.push(`${base}: "${String(id)}" is not ${base}2..${base}999`);
		}
		accounts[base] = valid; // an empty list is kept: for devin it means "no extra accounts", not the default
	}
	return { accounts, meta: readMeta((raw as Record<string, unknown>)[META_KEY], problems), problems };
}

/** Inter-extension event (nycode.events): `{ action: "add" | "remove", base, id }` for externally owned bases. */
export const ACCOUNTS_EVENT = "multi-accounts:changed";

/** Atomic write (temp file + rename), so a crash never leaves a half-written file. Meta is required: dropping it would
 * silently forget labels, disabled accounts and pools. */
export function writeAccounts(path: string, accounts: Accounts, meta: Meta): void {
	mkdirSync(dirname(path), { recursive: true });
	const out: Record<string, unknown> = { ...accounts };
	const kept: Partial<Meta> = {};
	if (Object.keys(meta.labels).length > 0) kept.labels = meta.labels;
	if (meta.disabled.length > 0) kept.disabled = meta.disabled;
	if (meta.pools.length > 0) kept.pools = meta.pools;
	if (Object.keys(kept).length > 0) out[META_KEY] = kept;
	atomicWriteFileSync(path, `${JSON.stringify(out, null, "\t")}\n`, { mode: 0o600 });
}

/** The lowest free `<base><n>` (n >= 2) not already an account nor a taken provider id. */
export function nextAccountId(base: string, accounts: Accounts, taken: (id: string) => boolean): string {
	const used = new Set(accounts[base] ?? []);
	for (let n = 2; n < 1000; n++) {
		const id = `${base}${n}`;
		if (!used.has(id) && !taken(id)) return id;
	}
	throw new Error(`multi-accounts: no free account id left for ${base}`);
}

/** Why `label` cannot name account `id` of `base` (whose accounts are `ids`, base included), or undefined. */
export function labelProblem(
	base: string,
	id: string,
	label: string,
	ids: readonly string[],
	meta: Meta,
): string | undefined {
	if (!LABEL.test(label)) return `"${label}" não é um nome válido (a-z, 0-9, . _ -, até 32)`;
	if (label === base || accountNumber(base, label) !== undefined || ids.includes(label))
		return `"${label}" parece um id de conta`;
	const owner = ids.find((other) => other !== id && meta.labels[other] === label);
	return owner ? `"${label}" já nomeia ${owner}` : undefined;
}

/** The account ids `ref` names: an id itself, else the ids whose label is `ref`. */
export function resolveRef(ref: string, allIds: readonly string[], meta: Meta): string[] {
	if (allIds.includes(ref)) return [ref];
	return allIds.filter((id) => meta.labels[id] === ref);
}
