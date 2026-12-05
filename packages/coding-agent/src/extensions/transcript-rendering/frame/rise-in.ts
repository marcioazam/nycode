/** Entrada "Nasce do fundo": a linha sobe do fundo em NASCE_MS, uma vez; `idade` undefined = já assentada. */
import { easeOut, esmaecer, safeAnsi } from "../motion/motion.ts";
import { idadeFim } from "../motion/tool-live-state.ts";

export const NASCE_MS = 450;
type Cores = { getBgAnsi?: (c: string) => string; getFgAnsi?: (c: string) => string };
const NASCIDAS_MAX = 300;

/** Entry progress (0..1, 1 = settled) of `chave`, which rises only the first time it is seen live (idadeFim knows the
 * end of the call); history and later redraws get 1. Each caller keeps its own `nascidas` map. */
export function progressoNasce(
	nascidas: Map<string, number>,
	chave: string,
	ctx: { toolCallId?: string; invalidate?: () => void },
	agora: number,
): number {
	const idade = nascidas.has(chave) ? undefined : idadeFim(ctx, NASCE_MS, agora);
	if (idade !== undefined) {
		if (nascidas.size > NASCIDAS_MAX) nascidas.clear();
		nascidas.set(chave, agora - idade);
	}
	const t0 = nascidas.get(chave);
	return t0 === undefined ? 1 : (agora - t0) / NASCE_MS;
}

/** `rows` faded `k` (0..1) of the way from the background, or unchanged when settled or the theme has no RGB. */
export function esmaeceLinhas(rows: string[], t: Cores, k: number): string[] {
	if (k >= 1) return rows;
	const f = safeAnsi(() => t.getBgAnsi?.("customMessageBg")),
		x = safeAnsi(() => t.getFgAnsi?.("text"));
	return f && x ? rows.map((l) => (l ? esmaecer(l, easeOut(k), f, x) : l)) : rows;
}

export function nasce(rows: string[], t: Cores, idade: number | undefined): string[] {
	if (idade === undefined) return rows;
	const f = safeAnsi(() => t.getBgAnsi?.("customMessageBg")),
		x = safeAnsi(() => t.getFgAnsi?.("text"));
	return f && x ? rows.map((l) => esmaecer(l, easeOut(idade / NASCE_MS), f, x)) : rows;
}
