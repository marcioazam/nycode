// Ported from the pre-migration harness: extensions/auto-resume/index.test.ts (17 cases; the kill-switch case now goes through the
// handler and `harness.autoResume` / NYCODE_AUTO_RESUME). HOME points at an empty directory so the HUD usage cache of
// the machine running the tests never feeds the account-limit wait.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { getAgentDir } from "../../../src/config.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import autoResumeExtension, {
	type Decision,
	decideResume,
	delayText,
	jitter,
	limitReset,
	markLimit,
	sleep,
} from "../../../src/extensions/auto-resume/index.ts";

function expectResume(decision: Decision): Extract<Decision, { action: "resume" }> {
	assert.equal(decision.action, "resume");
	if (decision.action !== "resume") throw new Error("Expected resume decision");
	return decision;
}

function expectMarked(error: string): string {
	const marked = markLimit(error);
	assert.ok(marked !== undefined, "expected limit error to be marked");
	return marked;
}

const register = autoResumeExtension;
const waiter =
	(waits: number[], result: boolean): typeof sleep =>
	async (ms) => {
		waits.push(ms);
		return result;
	};

// Test harness invokes registered handlers directly with partial event/context shapes.
type HandlerFn = (...args: unknown[]) => unknown;
type Handlers = {
	message_end: HandlerFn;
	after_provider_response: HandlerFn;
	agent_before_settle: HandlerFn;
	session_shutdown: HandlerFn;
};

/** Loads the extension against a fake API and returns the handlers it registered, by event name. */
function load(
	wait: typeof sleep,
	now?: () => number,
	settings: unknown = {},
	rand: () => number = () => 0.5, // jitter factor 1.0: waits stay exact
): Handlers {
	const map = new Map<string, HandlerFn>();
	register(
		{
			getSettings: () => settings,
			on: (event: string, fn: HandlerFn) => {
				map.set(event, fn);
			},
		} as unknown as ExtensionAPI,
		wait,
		now,
		rand,
	);
	const get = (name: string): HandlerFn => {
		const fn = map.get(name);
		if (!fn) throw new Error(`Missing handler ${name}`);
		return fn;
	};
	return {
		message_end: get("message_end"),
		after_provider_response: get("after_provider_response"),
		agent_before_settle: get("agent_before_settle"),
		session_shutdown: get("session_shutdown"),
	};
}

const ENV_KEYS = ["NYCODE_SUBAGENT", "NYCODE_AUTO_RESUME", "HOME", "USERPROFILE"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
	for (const k of ENV_KEYS) saved[k] = process.env[k];
	delete process.env.NYCODE_SUBAGENT;
	delete process.env.NYCODE_AUTO_RESUME;
	process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), "auto-resume-home-"));
});

afterEach(() => {
	for (const k of ENV_KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
});

describe("auto-resume", () => {
	const err = (errorMessage: string) => ({
		type: "message",
		message: { role: "assistant", stopReason: "error", errorMessage },
	});
	const ok = { type: "message", message: { role: "assistant", stopReason: "stop" } };
	const resumed = { type: "custom_message", customType: "auto-resume", content: "x" };

	it("sem erro: nada", () => {
		assert.equal(decideResume([ok]).action, "none");
		assert.equal(decideResume([]).action, "none");
	});

	it("503 retryável: tentativa 1 com 30s", () => {
		for (const m of ["503 credential validation failed", "503 status code (no body)"]) {
			const d = expectResume(decideResume([err(m)]));
			assert.equal(d.attempt, 1);
			assert.equal(d.delayMs, 30_000);
			assert.match(d.message, /^Auto-resume 1\/5: .*"503/);
		}
	});

	it("não retryável e overflow: nada", () => {
		assert.equal(decideResume([err("401 authentication_error: invalid x-api-key")]).action, "none");
		assert.equal(decideResume([err("400 invalid_request_error: messages.0 bad")]).action, "none");
		assert.equal(decideResume([err("prompt is too long: 250000 tokens > 200000 maximum")]).action, "none");
		assert.equal(decideResume([err("insufficient_quota 429")]).action, "none");
	});

	it("o que é transitório vem do @nycode/ai: códigos de socket e api_error também retomam", () => {
		assert.equal(decideResume([err("read ECONNRESET")]).action, "resume");
		assert.equal(decideResume([err('{"type":"error","error":{"type":"api_error"}}')]).action, "resume");
		// overflow tem prioridade sobre um padrão transitório na mesma mensagem
		assert.equal(decideResume([err("413 request_too_large: prompt is too long, timed out")]).action, "none");
	});

	it("contagem consecutiva, reset após resposta ok, give_up em 5", () => {
		const e = err("503 status code (no body)");
		const chain = (n: number) => [...Array.from({ length: n }, () => [e, resumed]).flat(), e];
		assert.equal(expectResume(decideResume(chain(1))).delayMs, 90_000);
		assert.equal(expectResume(decideResume(chain(2))).delayMs, 180_000);
		assert.equal(expectResume(decideResume(chain(4))).delayMs, 600_000);
		assert.equal(decideResume(chain(5)).action, "give_up");
		assert.equal(expectResume(decideResume([...chain(4).slice(0, -1), ok, e])).attempt, 1);
	});

	it("sleep abortável", async () => {
		const c = new AbortController();
		const p = sleep(60_000, c.signal);
		c.abort();
		assert.equal(await p, false);
		assert.equal(await sleep(1), true);
	});

	it("handler: continua com a mensagem; aborto e exceção liberam", async () => {
		const status: unknown[][] = [];
		const ctx = (branch: unknown[]) => ({
			sessionManager: { getBranch: () => branch },
			ui: { setStatus: (...a: unknown[]) => status.push(a) },
		});
		const handler = load(async () => true).agent_before_settle;
		const r = (await handler({ entries: [1] }, ctx([err("503")]))) as {
			continue: boolean;
			entries: Array<{ customType?: string }>;
		};
		assert.equal(r.continue, true);
		assert.equal(r.entries.at(-1)?.customType, "auto-resume");
		assert.equal(status.length, 2);
		assert.equal(status[1]?.[1], undefined);
		const aborted = load(async () => false).agent_before_settle;
		assert.equal(await aborted({ entries: [] }, ctx([err("503")])), undefined);
		assert.equal(await aborted({ entries: [] }, {}), undefined);
	});

	// ---- limite da conta (pedido 2026-11-13): sem retry, espera o reset e retoma ----
	const LIMIT =
		'429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."}}';
	const NOW = Date.UTC(2026, 10, 13, 15, 0, 0);

	it("markLimit: só o limite da conta vira não-retryável para o Nycode (quota exceeded), o resto fica igual", () => {
		const m = expectMarked(LIMIT);
		assert.match(m, /quota exceeded/);
		assert.ok(m.endsWith(LIMIT));
		assert.equal(markLimit(m), undefined, "idempotente");
		assert.equal(markLimit("429 Too Many Requests"), undefined, "throttle curto continua com o retry do Nycode");
		assert.equal(markLimit("503 overloaded"), undefined);
		const conciso =
			"429 rate_limit_error: This request would exceed your account's rate limit. Please try again later.";
		assert.match(expectMarked(conciso), /quota exceeded/, "formato conciso da Anthropic continua limite de conta");
	});

	it("limitReset: headers do 429, depois retry-after, depois o cache do HUD; só horários futuros", () => {
		const s = (ms: number) => String(Math.floor(ms / 1000));
		assert.equal(
			limitReset({ "anthropic-ratelimit-unified-reset": s(NOW + 3_600_000) }, undefined, NOW),
			NOW + 3_600_000,
		);
		assert.equal(
			limitReset({ "anthropic-ratelimit-unified-reset": new Date(NOW + 60_000).toISOString() }, undefined, NOW),
			NOW + 60_000,
		);
		const win = {
			"anthropic-ratelimit-unified-5h-status": "rejected",
			"anthropic-ratelimit-unified-5h-reset": s(NOW + 2_460_000),
			"anthropic-ratelimit-unified-7d-status": "allowed",
			"anthropic-ratelimit-unified-7d-reset": s(NOW + 9e8),
		};
		assert.equal(limitReset(win, undefined, NOW), NOW + 2_460_000, "a janela rejeitada manda");
		assert.equal(limitReset({ "retry-after": "120" }, undefined, NOW), NOW + 120_000);
		const cache = {
			rate_limits: {
				five_hour: { used_percentage: 99, resets_at: (NOW + 2_460_000) / 1000 },
				seven_day: { used_percentage: 40, resets_at: (NOW + 9e8) / 1000 },
			},
		};
		assert.equal(limitReset({}, cache, NOW), NOW + 2_460_000, "cache: a janela cheia");
		assert.equal(
			limitReset({}, { rate_limits: { seven_day: { used_percentage: 10, resets_at: (NOW + 5e6) / 1000 } } }, NOW),
			NOW + 5e6,
			"nenhuma cheia: o reset mais próximo",
		);
		assert.equal(
			limitReset(
				{ "anthropic-ratelimit-unified-reset": s(NOW - 1000) },
				{ rate_limits: { five_hour: { used_percentage: 100, resets_at: (NOW - 5) / 1000 } } },
				NOW,
			),
			undefined,
			"passado não vale",
		);
		assert.equal(limitReset({ "retry-after": "x" }, { junk: 1 }, NOW), undefined);
		assert.equal(
			limitReset({ "retry-after": new Date(NOW + 300_000).toUTCString() }, undefined, NOW),
			NOW + 300_000,
			"retry-after em HTTP-date",
		);
		const nearest = { "anthropic-ratelimit-unified-7d-reset": s(NOW + 9e7), "retry-after": "600" };
		assert.equal(
			limitReset(nearest, undefined, NOW),
			NOW + 600_000,
			"retry-after explícito vence a janela mais próxima não rejeitada",
		);
		assert.equal(
			limitReset({ "anthropic-ratelimit-unified-reset": s(NOW + 30 * 86_400_000) }, undefined, NOW),
			undefined,
			"reset além de 8 dias é inválido (estouraria o setTimeout)",
		);
	});

	it("decideResume: limite da conta espera até o reset + 1 min; desconhecido 15 min; 3 esperas e desiste; filhos não esperam", () => {
		const e = err(expectMarked(LIMIT));
		const d = expectResume(decideResume([e], {}, { now: NOW, resetAt: NOW + 2_460_000 }));
		assert.equal(d.delayMs, 2_460_000 + 60_000);
		assert.equal(d.kind, "limit");
		assert.match(d.message, /usage limit/);
		assert.equal(expectResume(decideResume([e], {}, { now: NOW })).delayMs, 15 * 60_000);
		const lim = { type: "custom_message", customType: "auto-resume-limit", content: "x" };
		assert.equal(expectResume(decideResume([e, lim, e, lim, e], {}, { now: NOW })).attempt, 3);
		assert.equal(decideResume([e, lim, e, lim, e, lim, e], {}, { now: NOW }).action, "give_up");
		assert.equal(
			decideResume([e], { NYCODE_SUBAGENT: "1" }, { now: NOW }).action,
			"none",
			"filho falha rápido; o principal espera",
		);
		assert.equal(expectResume(decideResume([err("503"), resumed, e], {}, { now: NOW })).kind, "limit");
	});

	it("handler: message_end marca o erro, after_provider_response guarda os headers do 429, settle espera e retoma", async () => {
		const waits: number[] = [];
		const h = load(waiter(waits, true), () => NOW);
		const msg = { role: "assistant", stopReason: "error", errorMessage: LIMIT };
		const r = (await h.message_end({ message: msg })) as { message: { errorMessage: string } };
		assert.match(r.message.errorMessage, /quota exceeded/);
		assert.equal(await h.message_end({ message: { role: "assistant", stopReason: "stop" } }), undefined);
		await h.after_provider_response({
			status: 429,
			headers: { "Anthropic-Ratelimit-Unified-Reset": String((NOW + 600_000) / 1000) },
		});
		await h.after_provider_response({ status: 200, headers: {} });
		const status: unknown[][] = [];
		const notes: unknown[][] = [];
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: r.message }] },
			ui: { setStatus: (...a: unknown[]) => status.push(a), notify: (...a: unknown[]) => notes.push(a) },
		};
		const out = (await h.agent_before_settle({ entries: [] }, ctx)) as {
			continue: boolean;
			entries: Array<{ customType?: string }>;
		};
		assert.deepEqual(waits, [660_000], "header do 429 sobrevive a um 200 sem headers de limite");
		assert.equal(out.continue, true);
		assert.equal(out.entries.at(-1)?.customType, "auto-resume-limit");
		assert.match(
			String(status[0]?.[1] ?? ""),
			/^⏸ limite de uso da conta · retoma sozinho às \d{2}:\d{2} · esc cancela$/,
		);
		assert.match(
			String(notes[0]?.[0] ?? ""),
			/^\u2063\u2063Limite de uso da conta atingido\na conversa retoma sozinha às .* · esc cancela$/,
		);
		assert.equal(
			notes[0]?.[1],
			"info",
			"caixa com fundo de aviso: o módulo de avisos só desenha a caixa em notify info",
		);
		assert.equal(status.at(-1)?.[1], undefined);
		assert.equal(notes.length, 1);
	});

	it("handler: resposta bem-sucedida descarta headers de um 429 antigo", async () => {
		const waits: number[] = [];
		const h = load(waiter(waits, true), () => NOW);
		await h.after_provider_response({
			status: 429,
			headers: { "anthropic-ratelimit-unified-reset": String((NOW + 3 * 3_600_000) / 1000) },
		});
		await h.message_end({ message: { role: "assistant", stopReason: "stop" } });
		assert.equal(await h.message_end({ message: { role: "user" } }), undefined);
		const r = (await h.message_end({ message: { role: "assistant", stopReason: "error", errorMessage: LIMIT } })) as {
			message: unknown;
		};
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: r.message }] },
			ui: { setStatus() {}, notify() {} },
		};
		await h.agent_before_settle({ entries: [] }, ctx);
		assert.deepEqual(
			waits,
			[15 * 60_000],
			"sem header nem cache: padrão de 15 min, não o reset de 3 h do 429 antigo",
		);
	});

	it("handler: depois de 3 esperas desiste e avisa (ui ou stderr)", async () => {
		const h = load(
			async () => true,
			() => NOW,
		);
		const r = (await h.message_end({ message: { role: "assistant", stopReason: "error", errorMessage: LIMIT } })) as {
			message: unknown;
		};
		const e = { type: "message", message: r.message };
		const lim = { type: "custom_message", customType: "auto-resume-limit", content: "x" };
		const branch = [e, lim, e, lim, e, lim, e];
		const notes: unknown[][] = [];
		const errs: string[] = [];
		const write = process.stderr.write;
		try {
			assert.equal(
				await h.agent_before_settle(
					{ entries: [] },
					{
						hasUI: true,
						sessionManager: { getBranch: () => branch },
						ui: { notify: (...a: unknown[]) => notes.push(a) },
					},
				),
				undefined,
			);
			process.stderr.write = ((chunk: string) => {
				errs.push(chunk);
				return true;
			}) as typeof process.stderr.write;
			await h.agent_before_settle({ entries: [] }, { hasUI: true, sessionManager: { getBranch: () => branch } });
		} finally {
			process.stderr.write = write;
		}
		assert.equal(notes[0]?.[1], "warning");
		assert.match(String(notes[0]?.[0] ?? ""), /desistiu após 3 esperas/);
		assert.match(errs.join(""), /desistiu após 3 esperas/);
	});

	it("handler: Esc durante a espera descarta os headers usados (a próxima espera não herda o reset antigo)", async () => {
		const waits: number[] = [];
		const h = load(waiter(waits, false), () => NOW);
		await h.after_provider_response({
			status: 429,
			headers: { "anthropic-ratelimit-unified-reset": String((NOW + 3 * 3_600_000) / 1000) },
		});
		const r = (await h.message_end({ message: { role: "assistant", stopReason: "error", errorMessage: LIMIT } })) as {
			message: unknown;
		};
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: r.message }] },
			ui: { setStatus() {}, notify() {} },
		};
		assert.equal(await h.agent_before_settle({ entries: [] }, ctx), undefined, "cancelado: não retoma");
		await h.agent_before_settle({ entries: [] }, ctx);
		assert.deepEqual(waits, [3 * 3_600_000 + 60_000, 15 * 60_000]);
	});

	it("handler: erro que não é de limite descarta headers de um 429 anterior", async () => {
		const waits: number[] = [];
		const h = load(waiter(waits, true), () => NOW);
		await h.after_provider_response({
			status: 429,
			headers: { "anthropic-ratelimit-unified-reset": String((NOW + 3 * 3_600_000) / 1000) },
		});
		assert.equal(
			await h.message_end({
				message: { role: "assistant", stopReason: "error", errorMessage: "429 too many requests" },
			}),
			undefined,
		);
		const r = (await h.message_end({ message: { role: "assistant", stopReason: "error", errorMessage: LIMIT } })) as {
			message: unknown;
		};
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: r.message }] },
			ui: { setStatus() {}, notify() {} },
		};
		await h.agent_before_settle({ entries: [] }, ctx);
		assert.deepEqual(
			waits,
			[15 * 60_000],
			"o 429 comum já foi tratado; seus headers não definem a espera do limite seguinte",
		);
	});

	it("handler: limite da conta sem UI (-p) desiste na hora e avisa no stderr; com UI espera", async () => {
		const waits: number[] = [];
		const h = load(waiter(waits, true), () => NOW);
		const r = (await h.message_end({ message: { role: "assistant", stopReason: "error", errorMessage: LIMIT } })) as {
			message: unknown;
		};
		const sessionManager = { getBranch: () => [{ type: "message", message: r.message }] };
		const errs: string[] = [];
		const write = process.stderr.write;
		process.stderr.write = ((chunk: string) => {
			errs.push(chunk);
			return true;
		}) as typeof process.stderr.write;
		try {
			assert.equal(await h.agent_before_settle({ entries: [] }, { hasUI: false, sessionManager }), undefined);
		} finally {
			process.stderr.write = write;
		}
		assert.deepEqual(waits, [], "sem UI: nenhuma espera");
		assert.match(errs.join(""), /without a UI/);
		const out = (await h.agent_before_settle(
			{ entries: [] },
			{ hasUI: true, sessionManager, ui: { setStatus() {}, notify() {} } },
		)) as { continue: boolean };
		assert.equal(out.continue, true);
		assert.equal(waits.length, 1, "com UI: espera como antes");
	});

	it("decideResume: limite da conta sem UI é give_up; 503 sem UI segue com retentativa", () => {
		const d = decideResume([err(expectMarked(LIMIT))], {}, { now: NOW, hasUI: false });
		assert.equal(d.action, "give_up");
		assert.equal(decideResume([err("503")], {}, { now: NOW, hasUI: false }).action, "resume");
	});

	it("kill switch: harness.autoResume=false or NYCODE_AUTO_RESUME=0 releases the settle without waiting", async () => {
		const waits: number[] = [];
		const settle = (settings: unknown) =>
			load(waiter(waits, true), undefined, settings).agent_before_settle(
				{ entries: [] },
				{
					sessionManager: { getBranch: () => [err("503")] },
				},
			);
		assert.equal(await settle({ harness: { autoResume: false } }), undefined);
		process.env.NYCODE_AUTO_RESUME = "0";
		assert.equal(await settle({}), undefined);
		assert.deepEqual(waits, []);
		process.env.NYCODE_AUTO_RESUME = "1";
		assert.equal(((await settle({ harness: { autoResume: false } })) as { continue: boolean }).continue, true);
		assert.deepEqual(waits, [30_000]);
	});

	it("503: a linha de status mostra a tentativa e o atraso", async () => {
		const status: unknown[][] = [];
		const handler = load(async () => true).agent_before_settle;
		await handler(
			{ entries: [] },
			{ sessionManager: { getBranch: () => [err("503")] }, ui: { setStatus: (...a: unknown[]) => status.push(a) } },
		);
		assert.equal(status[0]?.[1], "↻ nova tentativa em 30s · 1 de 5 · esc cancela");
	});

	it("cartão de limite: atualiza o mesmo cartão, só redesenha se o valor mudou e não exibe a instrução interna", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			let tempo = NOW;
			let renders = 0;
			let terminar: ((ok: boolean) => void) | undefined;
			interface LimitCardTest {
				redesenhar?: () => void;
				linhas(t: { fg: (c: string, x: string) => string; bold: (x: string) => string }): string[];
			}
			let cartao: LimitCardTest | undefined;
			const tema = { fg: (_c: string, x: string) => x, bg: (_c: string, x: string) => x, bold: (x: string) => x };
			const h = load(
				() =>
					new Promise((res) => {
						terminar = res;
					}),
				() => tempo,
			);
			await h.after_provider_response({ status: 429, headers: { "retry-after": "840" } }); // ignores the local HUD cache
			const marcado = expectMarked(LIMIT);
			const responder = h.agent_before_settle(
				{ entries: [] },
				{
					hasUI: true,
					sessionManager: { getBranch: () => [err(marcado)] },
					// The avisos module delivers the card by the global signal read during the synchronous notify.
					ui: {
						notify: () => {
							cartao = (globalThis as Record<symbol, unknown>)[
								Symbol.for("nycode:cartao-limite")
							] as LimitCardTest;
							cartao.redesenhar = () => renders++;
						},
					},
				},
			);
			assert.ok(cartao, "o cartão é entregue no notify síncrono");
			const inicial = cartao.linhas(tema).join("\n");
			assert.match(inicial, /retoma às \d{2}:\d{2} · faltam \d+ min/);
			assert.doesNotMatch(inicial, /│/);
			const primeiro = renders;
			vi.advanceTimersByTime(250);
			assert.equal(renders, primeiro);
			tempo += 120_000;
			vi.advanceTimersByTime(250);
			assert.equal(renders, primeiro + 1);
			assert.notEqual(cartao.linhas(tema).join("\n"), inicial);
			assert.ok(terminar);
			terminar(true);
			const out = (await responder) as { entries: Array<{ display: boolean }> };
			assert.equal(out.entries[0]?.display, false);
			assert.match(cartao.linhas(tema).join("\n"), /retomou às \d{2}:\d{2}/);
			const ultimo = renders;
			vi.advanceTimersByTime(60_000);
			assert.equal(renders, ultimo, "o timer foi removido");
		} finally {
			vi.useRealTimers();
		}
	});

	it("delayText: minutos só quando exatos, senão segundos", () => {
		assert.equal(delayText(30_000), "30s");
		assert.equal(delayText(90_000), "90s");
		assert.equal(delayText(180_000), "3 min");
		assert.equal(delayText(600_000), "10 min");
	});

	// Bug: during the account-limit wait, esc, ctrl+c and "send now" did nothing: the
	// agent run is over and ctx.signal is undefined, so the extension listens to the keyboard and the queue itself.
	it("espera cancelável: esc, ctrl+c ou mensagem na fila acordam a espera, sem retomar", async () => {
		for (const acordar of ["\x1b", "\x03", "\x1b[27u", "\x1b[99;5u", "fila"] as const) {
			let sinal: AbortSignal | undefined;
			let ouvinte: ((d: string) => unknown) | undefined;
			let soltou = 0;
			let fila = false;
			const h = load(
				(ms: number, sg?: AbortSignal) => {
					sinal = sg;
					return sleep(ms, sg);
				},
				() => NOW,
			);
			const status: unknown[][] = [];
			const ctx = {
				sessionManager: { getBranch: () => [err("503")] },
				signal: undefined,
				hasPendingMessages: () => fila,
				ui: {
					setStatus: (...a: unknown[]) => status.push(a),
					onTerminalInput: (f: (d: string) => unknown) => {
						ouvinte = f;
						return () => {
							soltou++;
						};
					},
				},
			};
			const p = h.agent_before_settle({ entries: [] }, ctx);
			await new Promise((res) => setTimeout(res, 5));
			assert.ok(sinal && !sinal.aborted && ouvinte, acordar);
			assert.equal(ouvinte?.("a"), undefined); // another key goes on to the editor and does not cancel
			assert.equal(sinal?.aborted, false);
			if (acordar === "fila") fila = true;
			else ouvinte?.(acordar);
			assert.equal(
				await Promise.race([p, new Promise((res) => setTimeout(() => res("travou"), 1500))]),
				undefined,
				acordar,
			);
			assert.equal(soltou, 1);
			assert.deepEqual(status.at(-1), ["auto-resume", undefined]);
		}
	});

	const user = { type: "message", message: { role: "user", content: "novo prompt" } };

	it("F1: prompt novo do usuário zera o contador de retomadas (503 e limite)", () => {
		const e = err("503 status code (no body)");
		const esgotado = Array.from({ length: 5 }, () => [e, resumed]).flat();
		assert.equal(decideResume([...esgotado, e]).action, "give_up", "sem prompt novo continua desistindo");
		const d = expectResume(decideResume([...esgotado, e, user, e]));
		assert.equal(d.attempt, 1);
		const le = err(expectMarked(LIMIT));
		const lim = { type: "custom_message", customType: "auto-resume-limit", content: "x" };
		const gastos = Array.from({ length: 3 }, () => [le, lim]).flat();
		assert.equal(decideResume([...gastos, le], {}, { now: NOW }).action, "give_up");
		assert.equal(expectResume(decideResume([...gastos, le, user, le], {}, { now: NOW })).attempt, 1);
	});

	it("F15: jitter ±20% com aleatoriedade injetável; limites exatos", () => {
		assert.equal(
			jitter(100_000, () => 0),
			80_000,
		);
		assert.equal(
			jitter(100_000, () => 0.5),
			100_000,
		);
		assert.ok(jitter(100_000, () => 0.999999) <= 120_000);
		assert.ok(jitter(100_000, () => 0.999999) > 119_000);
	});

	it("F15: o handler espera o atraso com jitter nas retomadas por erro", async () => {
		const waits: number[] = [];
		const h = load(
			waiter(waits, true),
			() => NOW,
			{},
			() => 0,
		);
		await h.agent_before_settle({ entries: [] }, { sessionManager: { getBranch: () => [err("503")] } });
		assert.deepEqual(waits, [24_000]);
	});

	it("F16: o cache do HUD só entra na espera pelo limite da conta; erro 503 não o consulta", async () => {
		const dir = join(process.env.HOME as string, ".claude", "plugins", "claude-hud");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "usage-cache.json"),
			JSON.stringify({ data: { fiveHour: { resetAt: new Date(NOW + 600_000).toISOString() } } }),
		);
		const waits: number[] = [];
		const h = load(
			waiter(waits, true),
			() => NOW,
			{},
			() => 0.5,
		);
		await h.agent_before_settle({ entries: [] }, { sessionManager: { getBranch: () => [err("503")] } });
		assert.deepEqual(waits, [30_000], "503: o atraso é o do erro, sem consultar o cache");
	});

	it("o cache do HUD descreve só a conta anthropic: outro provedor sem headers espera o padrão de 15 min", async () => {
		const dir = join(getAgentDir(), "plugins", "claude-hud");
		mkdirSync(dir, { recursive: true });
		const reset = (NOW + 600_000) / 1000;
		writeFileSync(
			join(dir, "usage-cache.json"),
			JSON.stringify({ at: NOW, rate_limits: { five_hour: { used_percentage: 99, resets_at: reset } } }),
		);
		const waitFor = async (provider: string) => {
			const waits: number[] = [];
			const h = load(waiter(waits, true), () => NOW);
			const message = { role: "assistant", provider, stopReason: "error", errorMessage: expectMarked(LIMIT) };
			await h.agent_before_settle(
				{ entries: [] },
				{ hasUI: true, sessionManager: { getBranch: () => [{ type: "message", message }] } },
			);
			return waits;
		};
		assert.deepEqual(await waitFor("anthropic"), [660_000], "anthropic: reset do cache + 1 min");
		assert.deepEqual(await waitFor("anthropic3"), [900_000], "outra conta: o cache não a descreve");
	});

	it("sanitizes terminal escape sequences from provider errors in resume and give_up messages (U02-EXT38-003)", () => {
		const payload = "503 \x1b]52;c;QQ==\x07\x1b[2J overloaded";
		const resumedDecision = expectResume(decideResume([err(payload)]));
		assert.ok(!resumedDecision.message.includes("\x1b"));
		assert.ok(!resumedDecision.message.includes("\x07"));

		const limitPayload = expectMarked(`hit your usage limit \x1b]0;title\x07`);
		const giveUp = decideResume([err(limitPayload)], {}, { now: NOW, hasUI: false });
		assert.equal(giveUp.action, "give_up");
		if (giveUp.action === "give_up") {
			assert.ok(!giveUp.message.includes("\x1b"));
			assert.ok(!giveUp.message.includes("\x07"));
		}
	});

	it("clamps non-positive limit delays and ignores malformed HUD caches (U02-EXT38-004)", () => {
		const le = err(expectMarked(LIMIT));
		const d = expectResume(decideResume([le], {}, { now: NOW, resetAt: NOW - 120_000 }));
		assert.ok(d.delayMs >= 1_000);
		assert.equal(limitReset({}, { rate_limits: "corrupt" }, NOW), undefined);
		assert.equal(limitReset({}, { rate_limits: [1, 2, 3] }, NOW), undefined);
	});

	it("property tests: limitReset always returns a bounded future timestamp, markLimit is idempotent, jitter stays within ±20%", () => {
		fc.assert(
			fc.property(
				fc.dictionary(
					fc.constantFrom(
						"retry-after",
						"anthropic-ratelimit-unified-reset",
						"anthropic-ratelimit-unified-5h-status",
						"anthropic-ratelimit-unified-5h-reset",
					),
					fc.string({ maxLength: 32 }),
				),
				fc.anything(),
				(headers, cache) => {
					const res = limitReset(headers, cache, NOW);
					if (res !== undefined) {
						assert.ok(Number.isFinite(res));
						assert.ok(res > NOW);
						assert.ok(res <= NOW + 8 * 86_400_000);
					}
				},
			),
			{ numRuns: 100 },
		);
		fc.assert(
			fc.property(fc.string({ maxLength: 80 }), (msg) => {
				const once = markLimit(msg);
				if (once !== undefined) assert.equal(markLimit(once), undefined);
			}),
			{ numRuns: 100 },
		);
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1_000_000 }),
				fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
				(ms, r) => {
					const j = jitter(ms, () => r);
					assert.ok(j >= Math.floor(ms * 0.8) && j <= Math.ceil(ms * 1.2));
				},
			),
			{ numRuns: 100 },
		);
	});
});
