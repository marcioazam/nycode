// Correlação registro ↔ trilha (trace_id/span_id), /diagnostico trace, /doctor sem limpar a faixa e detectores de ponta a ponta.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	type Model,
	normalizeContext,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@nycode/ai";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import * as __d_index from "../../../../src/extensions/diagnostics/index.ts";
import * as __d_registro from "../../../../src/extensions/diagnostics/issue-log.ts";
import type { PainelDiagnostico } from "../../../../src/extensions/diagnostics/panel.ts";

// The rendering reads TERM: pin it so the suite does not depend on the shell it runs in.
beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

const m = __d_index;
const { lerCaixa } = __d_registro;
const SINK = Symbol.for("nycode:diag");
const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s };

type OtlpAttrValue = { stringValue?: string; intValue?: string; boolValue?: boolean; doubleValue?: number };
type OtlpAttr = { key: string; value: OtlpAttrValue };
type OtlpSpan = {
	traceId: string;
	spanId: string;
	parentSpanId?: string;
	name: string;
	attributes: OtlpAttr[];
};
type OtlpBatch = {
	resourceSpans: Array<{
		resource: { attributes: OtlpAttr[] };
		scopeSpans: Array<{ spans: OtlpSpan[] }>;
	}>;
};
type DiagRow = {
	severityNumber: number;
	severityText: string;
	source: string;
	"error.type": string;
	body: string;
	session?: string;
	trace_id?: string;
	span_id?: string;
};
type Handler = (...a: unknown[]) => unknown;
type MockCommand = {
	description: string;
	handler: (args: string, ctx: MockCtx) => Promise<void> | void;
	getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
};
type CustomFactory = (
	tui: { requestRender(): void },
	th: typeof theme,
	kb: unknown,
	done: () => void,
) => PainelDiagnostico;
type MockUi = {
	theme: typeof theme;
	notify: (msg: string, tipo: string) => void;
	setStatus: (k: string, v: string | undefined) => void;
	setWidget: (k: string, v: unknown) => void;
	custom: (f: CustomFactory) => Promise<void>;
	painel?: PainelDiagnostico;
};
type MockRuntime = {
	streamSimple: (...a: unknown[]) => { result: () => Promise<unknown> };
	stream: (...a: unknown[]) => { result: () => Promise<unknown> };
	proximo: (...a: unknown[]) => { result: () => Promise<unknown> };
};
type MockCtx = {
	hasUI: boolean;
	ui: MockUi;
	model: { provider: string; id: string };
	sessionManager: { getSessionId: () => string };
	modelRegistry: { runtime: MockRuntime; hasConfiguredAuth: () => boolean };
};
type GlobalWithSink = typeof globalThis & { [SINK]?: (entry: unknown) => void };
type Vigia = { f: () => void; ms: number; ativo: boolean; unrefs: number; unref(): void };

function cria(env: Record<string, string> = {}, hasUI = true) {
	const d = mkdtempSync(join(tmpdir(), "diag-cor-"));
	const handlers = new Map<string, Handler>();
	const comandos = new Map<string, MockCommand>();
	const barramento = new Map<string, Handler>();
	const nycode = {
		on: (n: string, h: Handler) => handlers.set(n, h),
		registerCommand: (n: string, c: MockCommand) => comandos.set(n, c),
		registerShortcut() {},
		events: { on: (n: string, h: Handler) => barramento.set(n, h) },
	};
	const widgets: unknown[] = [];
	const status: Array<string | undefined> = [];
	const notices: Array<[string, string]> = [];
	const ui: MockUi = {
		theme,
		notify: (msg: string, tipo: string) => {
			notices.push([msg, tipo]);
		},
		setStatus: (_k: string, v: string | undefined) => {
			status.push(v);
		},
		setWidget: (_k: string, v: unknown) => {
			widgets.push(v);
		},
		custom: async (f: CustomFactory) => {
			ui.painel = f({ requestRender() {} }, theme, null, () => {});
		},
	};
	const rt: MockRuntime = {
		streamSimple: (...a: unknown[]) => rt.proximo(...a),
		stream: (...a: unknown[]) => rt.proximo(...a),
		proximo: () => ({ result: () => Promise.resolve({ stopReason: "stop" }) }),
	};
	const ctx: MockCtx = {
		hasUI,
		ui,
		model: { provider: "p", id: "m" },
		sessionManager: { getSessionId: () => "sess-1" },
		modelRegistry: { runtime: rt, hasConfiguredAuth: () => true },
	};
	let t = Date.parse("2026-11-14T12:00:00Z");
	const timers: Vigia[] = [];
	const timer = {
		setInterval: (f: () => void, ms: number) => {
			const h: Vigia = {
				f,
				ms,
				ativo: true,
				unrefs: 0,
				unref() {
					h.unrefs++;
				},
			};
			timers.push(h);
			return h;
		},
		clearInterval: (h: unknown) => {
			if (h && typeof h === "object" && "ativo" in h) (h as Vigia).ativo = false;
		},
	};
	// minimal ExtensionAPI test stub for trace-correlation tests
	m.montar(nycode as unknown as ExtensionAPI, {
		env,
		agora: () => t,
		dir: join(d, "diag"),
		console: { warn() {}, error() {} },
		processo: { on() {}, off() {} },
		crashes: join(d, "crashes.json"),
		colunas: () => 100,
		exec: async () => ({ code: 0, stdout: "OK\n", stderr: "" }),
		timer,
	});
	const h = (n: string, ...a: unknown[]) => {
		const fn = handlers.get(n);
		assert.ok(fn, `missing handler ${n}`);
		return fn(...a);
	};
	const cmd = (n: string): MockCommand => {
		const c = comandos.get(n);
		assert.ok(c, `missing command ${n}`);
		return c;
	};
	const painel = (): PainelDiagnostico => {
		assert.ok(ui.painel, "expected painel");
		return ui.painel;
	};
	const ler = <T = unknown>(f: string): T[] =>
		existsSync(join(d, "diag", f))
			? readFileSync(join(d, "diag", f), "utf8")
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l) as T)
			: [];
	const traces = (): OtlpSpan[] =>
		ler<OtlpBatch>("traces.jsonl").flatMap((l) =>
			l.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)),
		);
	return {
		d,
		env,
		h,
		emit: (canal: string, dados: unknown) => barramento.get(canal)?.(dados),
		ler,
		comandos,
		cmd,
		ui,
		painel,
		ctx,
		rt,
		notices,
		widgets,
		status,
		timers,
		traces,
		log: () => ler<DiagRow>("diag.jsonl"),
		avanca: (ms: number) => {
			t += ms;
			return t;
		},
		start: () => h("session_start", {}, ctx),
		fim: () => h("session_shutdown", {}),
	};
}
const tick = () => new Promise((r) => setImmediate(r));
const sink = (x: object) => {
	const fn = (globalThis as GlobalWithSink)[SINK];
	assert.ok(fn, "expected global diag sink");
	fn(x);
};
const toolErro = (t: ReturnType<typeof cria>, id: string, nome = "bash") => {
	t.h("tool_execution_start", { toolCallId: id, toolName: nome });
	t.h("tool_execution_end", {
		toolCallId: id,
		toolName: nome,
		isError: true,
		result: { content: [{ type: "text", text: `falhou ${id}` }] },
	});
};
const detector = (t: ReturnType<typeof cria>) =>
	t
		.log()
		.filter((x) => x.source === "detector")
		.map((x) => [x["error.type"], x.severityNumber, x.body]);

test("diag.jsonl leva trace_id e span_id do span ativo: raiz, turno, tool, chamada de modelo e hook", async () => {
	const t = cria();
	t.start();
	t.ui.notify("antes do agente", "warning"); // sem turno: raiz
	t.h("agent_start", {});
	t.h("turn_start", { turnIndex: 0 });
	t.ui.notify("no turno", "warning");
	t.h("tool_execution_start", { toolCallId: "c1", toolName: "bash" });
	t.ui.notify("durante a tool", "warning");
	t.h("tool_execution_end", {
		toolCallId: "c1",
		toolName: "bash",
		isError: true,
		result: { content: [{ type: "text", text: "tool falhou" }] },
	});
	t.rt.proximo = () => ({ result: () => Promise.reject(new Error("rede caiu")) });
	t.rt.streamSimple({ provider: "p", id: "m" }, {}, {});
	t.ui.notify("durante o chat", "warning");
	await tick();
	await tick();
	sink({
		sev: 17,
		fonte: "hook",
		tipo: "hook",
		msg: "Stop · h.sh · saiu 1 · 3 ms",
		dados: { evento: "Stop", comando: "/x/h.sh", code: 1, durMs: 3, timedOut: false },
	});
	t.h("turn_end", {});
	t.h("agent_end", {});
	await t.fim();
	const sp = t.traces();
	const log = t.log();
	const traceId = t.env.TRACEPARENT?.split("-")[1];
	assert.ok(traceId);
	assert.ok(log.length >= 7 && log.every((l) => l.trace_id === traceId && /^[0-9a-f]{16}$/.test(l.span_id ?? "")));
	assert.ok(sp.every((s) => s.traceId === traceId));
	const spanDe = (body: string) => sp.find((s) => s.spanId === log.find((l) => l.body === body)?.span_id)?.name;
	assert.equal(spanDe("antes do agente"), "nycode");
	assert.equal(spanDe("no turno"), "turn");
	assert.equal(spanDe("durante a tool"), "execute_tool bash");
	assert.equal(spanDe("tool falhou"), "execute_tool bash"); // o erro aponta para a tool que falhou, já fechada
	assert.equal(spanDe("durante o chat"), "chat p/m");
	assert.equal(spanDe("rede caiu"), "chat p/m");
	assert.equal(spanDe("Stop · h.sh · saiu 1 · 3 ms"), "nycode.hook Stop");
	// leitores antigos: os campos de antes continuam iguais
	const l = log.find((x) => x.body === "tool falhou");
	assert.ok(l);
	assert.deepEqual(
		[l.severityNumber, l.severityText, l.source, l["error.type"], l.session],
		[13, "WARN", "tool", "bash", "sess-1"],
	);
});

test("painel: detalhe do registro mostra trace e span; crash de outra execução fica sem ids", async () => {
	const t = cria();
	writeFileSync(
		join(t.d, "crashes.json"),
		JSON.stringify([
			{ timestamp: Date.parse("2026-11-14T11:00:00Z"), message: "caiu antes", stack: "Error: caiu antes" },
		]),
	);
	t.start();
	t.ui.notify("falha", "error");
	await t.cmd("diagnostico").handler("", t.ctx);
	t.painel().handleInput("\r");
	const traceId = t.env.TRACEPARENT?.split("-")[1];
	assert.ok(traceId);
	assert.ok(
		t
			.painel()
			.render(100)
			.join("\n")
			.includes(`trace ${traceId.slice(0, 8)}… · span `),
	);
	t.painel().handleInput("\r");
	t.painel().handleInput("\x1b[B");
	t.painel().handleInput("\r");
	const crash = t.painel().render(100).join("\n");
	assert.ok(crash.includes("caiu antes") && !crash.includes("trace "));
});

test("/diagnostico trace: avisa o trace id e os dois arquivos; completa os subcomandos", async () => {
	const t = cria({ HOME: "/home/fulano" });
	t.start();
	const cmd = t.cmd("diagnostico");
	await cmd.handler("trace", t.ctx);
	const notice = t.notices.at(-1);
	assert.ok(notice);
	const [msg, tipo] = notice;
	const traceId = t.env.TRACEPARENT?.split("-")[1];
	assert.equal(tipo, "info");
	assert.equal(
		msg,
		`trace ${traceId} · trilha: ${join(t.d, "diag", "traces.jsonl")} · registro: ${join(t.d, "diag", "diag.jsonl")}`,
	);
	assert.equal(t.ui.painel, undefined); // não abre o painel
	assert.deepEqual(
		cmd.getArgumentCompletions?.("")?.map((x) => x.value),
		["eventos", "trace", "limpar"],
	);
	assert.deepEqual(
		cmd.getArgumentCompletions?.("tr")?.map((x) => x.value),
		["trace"],
	);
	assert.equal(cmd.getArgumentCompletions?.("zz"), null);
	await cmd.handler("xis", t.ctx);
	assert.deepEqual(t.notices.at(-1), ["uso: /diagnostico [eventos|trace|limpar]", "info"]);
});

test("/doctor não limpa o contador do rodapé; /diagnostico marca como visto e o `l` do painel limpa", async () => {
	const t = cria();
	t.start();
	t.ui.notify("atenção", "warning");
	assert.equal(t.status.at(-1), "▲ 1 aviso · ctrl+e abre");
	const nStatus = t.status.length;
	await t.cmd("doctor").handler("", t.ctx);
	assert.equal(t.painel().aba, "saúde");
	assert.equal(t.status.length, nStatus, "rodapé intocado pelo /doctor");
	assert.equal(t.status.at(-1), "▲ 1 aviso · ctrl+e abre");
	await t.cmd("diagnostico").handler("", t.ctx);
	assert.equal(t.status.at(-1), "diagnóstico: 1", "visto: o rodapé troca a contagem pelo total da sessão");
	t.ui.notify("outra", "warning");
	assert.equal(t.status.at(-1), "▲ 1 aviso · ctrl+e abre");
	t.painel().handleInput("l");
	assert.equal(t.status.at(-1), undefined);
});

test("aviso do wrapper: vira contagem no rodapé, sem notify, e o texto fica inteiro no registro", () => {
	const t = cria();
	t.start();
	sink({
		sev: 13,
		fonte: "wrapper",
		tipo: "patch",
		msg: "nycode: Nycode 9.9.9 is not 1.7.0, skipping harness patches",
	});
	assert.equal(t.status.at(-1), "▲ 1 aviso · ctrl+e abre");
	assert.deepEqual(t.notices, [], "nenhum notify: o aviso só aparece no rodapé e no modal");
	assert.equal(t.log().at(-1)?.body, "nycode: Nycode 9.9.9 is not 1.7.0, skipping harness patches");
});

test("detectores de ponta a ponta: hook lento, tool em laço, modelo lento e falhas de modelo", async () => {
	const t = cria();
	t.start();
	sink({
		sev: 9,
		fonte: "hook",
		tipo: "hook",
		msg: "Stop · lento.sh · ok · 2500 ms",
		quieto: true,
		dados: { evento: "Stop", comando: "/x/lento.sh a", code: 0, durMs: 2500, timedOut: false },
	});
	sink({
		sev: 9,
		fonte: "hook",
		tipo: "hook",
		msg: "Stop · lento.sh · ok · 2600 ms",
		quieto: true,
		dados: { evento: "Stop", comando: "/x/lento.sh a", code: 0, durMs: 2600, timedOut: false },
	});
	assert.deepEqual(detector(t), [["hook-lento", 13, "hook Stop · lento.sh levou 2500 ms"]]);
	assert.equal(t.status.at(-1), "▲ 1 aviso · ctrl+e abre"); // no rodapé como qualquer aviso
	assert.deepEqual(t.notices, []); // sem notify extra: o rodapé já mostra

	toolErro(t, "a");
	toolErro(t, "b");
	assert.equal(detector(t).length, 1);
	toolErro(t, "c");
	assert.deepEqual(detector(t).at(-1), ["tool-em-laco", 13, "tool bash falhou 3 vezes seguidas"]);

	let soltar: (v: unknown) => void = () => {};
	t.rt.proximo = () => ({
		result: () =>
			new Promise((r) => {
				soltar = r;
			}),
	});
	t.rt.streamSimple({ provider: "p", id: "m" }, {}, {});
	t.avanca(130_000);
	soltar({ stopReason: "stop" });
	await tick();
	assert.deepEqual(detector(t).at(-1), ["modelo-lento", 13, "modelo p/m levou 130 s"]);

	t.rt.proximo = () => ({ result: () => Promise.reject(new Error(`529 ${Math.random()}`)) });
	for (let i = 0; i < 3; i++) {
		t.rt.streamSimple({ provider: "p", id: "m" }, {}, {});
		await tick();
		await tick();
	}
	assert.deepEqual(detector(t).at(-1), ["erros-de-modelo", 17, "3 chamadas de modelo falharam em 5 min"]);
	assert.equal(detector(t).length, 4);
	// a detecção aponta para um span da trilha
	await t.fim();
	const ids = new Set(t.traces().map((s) => s.spanId));
	assert.ok(
		t
			.log()
			.filter((x) => x.source === "detector")
			.every((x) => x.span_id !== undefined && ids.has(x.span_id)),
	);
	// e aparece no painel como qualquer entrada
	await t.cmd("diagnostico").handler("", t.ctx);
	assert.ok(t.painel().render(100).join("\n").includes("3 chamadas de modelo falharam em 5 min"));
});

test("tool travada: intervalo de 30 s injetado, sem segurar o processo, checado nos eventos e limpo no shutdown", async () => {
	const t = cria();
	assert.equal(t.timers.length, 0);
	t.start();
	t.start(); // segundo session_start não cria outro intervalo
	assert.deepEqual(
		t.timers.map((x) => [x.ms, x.ativo, x.unrefs]),
		[[30_000, true, 1]],
	);
	t.h("tool_execution_start", { toolCallId: "longa", toolName: "web_fetch" }); // não `subagent`: ele é longo por natureza e fora do alerta (D12)
	const firstTimer = t.timers[0];
	assert.ok(firstTimer);
	t.avanca(9 * 60_000);
	firstTimer.f();
	assert.deepEqual(detector(t), []);
	t.avanca(2 * 60_000);
	firstTimer.f();
	firstTimer.f();
	assert.deepEqual(detector(t), [["tool-travada", 13, "tool web_fetch rodando há 11 min"]]);
	// também nos eventos de turno e de tool, sem esperar o intervalo
	t.h("tool_execution_start", { toolCallId: "outra", toolName: "bash" });
	t.avanca(10 * 60_000);
	t.h("turn_start", { turnIndex: 1 });
	assert.deepEqual(detector(t).at(-1), ["tool-travada", 13, "tool bash rodando há 10 min"]);
	assert.equal(detector(t).length, 2);
	await t.fim();
	assert.equal(firstTimer.ativo, false);
	t.start(); // nova sessão no mesmo processo: intervalo novo
	assert.deepEqual(
		t.timers.map((x) => x.ativo),
		[false, true],
	);
	await t.fim();
});

test("limites pelo ambiente: valor próprio, 0 desliga e lixo cai no padrão", () => {
	const hook = (ms: number) =>
		sink({
			sev: 9,
			fonte: "hook",
			tipo: "hook",
			msg: `Stop · h · ok · ${ms} ms`,
			quieto: true,
			dados: { evento: "Stop", comando: "h", code: 0, durMs: ms, timedOut: false },
		});
	const a = cria({ NYCODE_DIAG_HOOK_LENTO_MS: "100" });
	a.start();
	hook(150);
	assert.deepEqual(detector(a), [["hook-lento", 13, "hook Stop · h levou 150 ms"]]);
	const b = cria({ NYCODE_DIAG_HOOK_LENTO_MS: "0", NYCODE_DIAG_TOOL_TRAVADA_MS: "0" });
	b.start();
	hook(99_999);
	b.h("tool_execution_start", { toolCallId: "x", toolName: "bash" });
	b.avanca(3_600_000);
	b.timers[0]?.f();
	assert.deepEqual(detector(b), []);
	const c = cria({ NYCODE_DIAG_HOOK_LENTO_MS: "rápido" });
	c.start();
	hook(1999);
	assert.deepEqual(detector(c), []);
	hook(2000);
	assert.equal(detector(c).length, 1);
});

test("filho: detecção vai pela caixa do pai com a fonte sub e o tipo detector:<regra>; contrato TSV sem colunas novas", async () => {
	const inbox = join(mkdtempSync(join(tmpdir(), "diag-in-")), "inbox.tsv");
	const t = cria({ NYCODE_SUBAGENT: "1", NYCODE_DIAG_INBOX: inbox }, false);
	t.start();
	assert.equal(t.timers.length, 1);
	toolErro(t, "a");
	toolErro(t, "b");
	toolErro(t, "c");
	const linhas = readFileSync(inbox, "utf8").trimEnd().split("\n");
	const det = linhas.filter((l) => l.includes("detector:"));
	assert.deepEqual(det, ["13\tsub\tdetector:tool-em-laco\ttool bash falhou 3 vezes seguidas"]);
	assert.ok(linhas.every((l) => l.split("\t").length <= 5)); // sev, fonte, tipo, msg[, detalhe]
	assert.deepEqual(
		lerCaixa(inbox, 0)
			.entradas.filter((e) => e.tipo.startsWith("detector"))
			.map((e) => [e.sev, e.fonte, e.msg]),
		[[13, "sub", "tool bash falhou 3 vezes seguidas"]],
	);
	await t.fim();
	assert.equal(t.timers[0]?.ativo, false);
});

// D11 (docs/sync-observabilidade.md): o canal nycode:subagent vira evento persistente com os ids de correlação.
const attr = (s: OtlpSpan | undefined, k: string) => s?.attributes.find((a) => a.key === k)?.value;
test("D11: nycode:subagent start/stop viram spans persistentes com gen_ai.tool.call.id, nycode.run.id, etapa e desfecho; campos ausentes ficam de fora", async () => {
	const t = cria();
	t.start();
	t.emit("nycode:subagent", {
		phase: "start",
		agentType: "swarm-worker",
		agentId: "fg-ab12cd34",
		toolCallId: "call_9",
		planStep: 4,
	});
	t.emit("nycode:subagent", {
		phase: "stop",
		agentType: "swarm-worker",
		agentId: "fg-ab12cd34",
		toolCallId: "call_9",
		planStep: 4,
		state: "done",
		exitCode: 0,
		partial: true,
		lastAssistantMessage: "segredo do texto",
	});
	t.emit("nycode:subagent", { phase: "start", agentType: "Explore", agentId: "bg-00000001" }); // sem correlação (plano ausente)
	t.emit("nycode:subagent", { phase: "lixo", agentType: "x", agentId: "y" });
	await t.fim();
	const sp = t.traces().filter((s) => s.name.startsWith("nycode.subagent"));
	assert.deepEqual(
		sp.map((s) => s.name),
		["nycode.subagent start", "nycode.subagent stop", "nycode.subagent start"],
	);
	assert.equal(attr(sp[0], "gen_ai.tool.call.id")?.stringValue, "call_9");
	assert.equal(attr(sp[0], "nycode.run.id")?.stringValue, "fg-ab12cd34");
	assert.equal(attr(sp[0], "nycode.plan.step")?.intValue, "4");
	assert.equal(attr(sp[1], "nycode.run.state")?.stringValue, "done");
	assert.equal(attr(sp[1], "nycode.run.partial")?.boolValue, true);
	assert.equal(attr(sp[2], "gen_ai.tool.call.id"), undefined);
	assert.equal(attr(sp[2], "nycode.plan.step"), undefined);
	assert.ok(!JSON.stringify(sp).includes("segredo do texto"), "a saída do agente nunca entra na trilha");
});

test("D11: o filho leva NYCODE_FLEET_RUN_ID como nycode.run.id no recurso OTel; o pai e id inválido não", async () => {
	const recurso = async (env: Record<string, string>) => {
		const t = cria(env, false);
		await t.start();
		t.h("tool_execution_start", { toolCallId: "c", toolName: "bash" });
		t.h("tool_execution_end", { toolCallId: "c", toolName: "bash", result: { content: [] } });
		await t.fim();
		return t
			.ler<OtlpBatch>("traces.jsonl")[0]
			?.resourceSpans[0]?.resource.attributes.find((a) => a.key === "nycode.run.id")?.value.stringValue;
	};
	assert.equal(await recurso({ NYCODE_SUBAGENT: "1", NYCODE_FLEET_RUN_ID: "fg-1" }), "fg-1");
	assert.equal(await recurso({ NYCODE_FLEET_RUN_ID: "fg-1" }), undefined);
	assert.equal(await recurso({ NYCODE_SUBAGENT: "1", NYCODE_FLEET_RUN_ID: "../x" }), undefined);
});

test("U2: chat leva cache_write e response id, retry vira evento filho e tool leva prepare_ms", async () => {
	type RetryInfo = {
		attempt: number;
		delayMs: number;
		decision: { kind: string; delayMs?: number; reason?: string; guidance?: string };
		statusCode?: number;
	};
	type OptionsComRetry = SimpleStreamOptions & { onRetry?: (info: RetryInfo) => void };
	const t = cria();
	const faux = fauxProvider({ provider: "fauxretry" });
	faux.setResponses([
		(_context, options) => {
			(options as OptionsComRetry | undefined)?.onRetry?.({
				attempt: 1,
				delayMs: 250,
				decision: { kind: "backoff", delayMs: 250 },
				statusCode: 429,
			});
			return fauxAssistantMessage("ok", { responseId: "resp-1" });
		},
	]);
	t.rt.streamSimple = (...a: unknown[]) =>
		faux.provider.streamSimple(a[0] as Model<string>, a[1] as TranscriptContext, a[2] as SimpleStreamOptions);
	t.start();
	const model = faux.getModel();
	let retriesOriginais = 0;
	const ret = t.rt.streamSimple(
		model,
		normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 0 }] }),
		{
			sessionId: "sessao-cache",
			onRetry: () => {
				retriesOriginais++;
			},
		},
	);
	await ret.result();
	await tick();
	t.h("tool_execution_start", { toolCallId: "tool-u2", toolName: "bash" });
	t.avanca(50);
	t.h("tool_execution_end", {
		toolCallId: "tool-u2",
		toolName: "bash",
		isError: false,
		durationMs: 20,
		result: { content: [] },
	});
	await t.fim();
	const sp = t.traces();
	const chat = sp.find((s) => s.name === `chat ${model.provider}/${model.id}`);
	assert.ok(chat);
	assert.equal(attr(chat, "gen_ai.response.id")?.stringValue, "resp-1");
	assert.ok(Number(attr(chat, "gen_ai.usage.cache_write.input_tokens")?.intValue) > 0);
	assert.equal(attr(chat, "gen_ai.usage.cache_creation.input_tokens"), undefined);
	const retry = sp.find((s) => s.name === "nycode.retry");
	assert.ok(retry);
	assert.equal(retry.parentSpanId, chat.spanId);
	assert.equal(attr(retry, "retry.attempt")?.intValue, "1");
	assert.equal(attr(retry, "retry.delay_ms")?.intValue, "250");
	assert.equal(attr(retry, "retry.decision")?.stringValue, "backoff");
	assert.equal(attr(retry, "http.response.status_code")?.intValue, "429");
	assert.equal(retriesOriginais, 1, "o onRetry do chamador continua encadeado");
	const tool = sp.find((s) => s.name === "execute_tool bash");
	assert.ok(tool);
	assert.equal(attr(tool, "nycode.tool.duration_ms")?.intValue, "20");
	assert.equal(attr(tool, "nycode.tool.prepare_ms")?.intValue, "30");
});

test("L9: tool_call idêntica depois do limiar é bloqueada com mensagem ao modelo e registrada; 0 desliga", () => {
	const chama = (t: ReturnType<typeof cria>, id: string, input: object) => {
		const r = t.h("tool_call", { toolCallId: id, toolName: "bash", input }) as
			| { block?: boolean; reason?: string }
			| undefined;
		if (r === undefined || !r.block) {
			t.h("tool_execution_start", { toolCallId: id, toolName: "bash" });
			t.h("tool_execution_end", { toolCallId: id, toolName: "bash", isError: false, result: {} });
		}
		return r;
	};
	const t = cria({ NYCODE_DIAG_TOOL_LACO_BLOQUEIO: "3" });
	t.start();
	for (let i = 0; i < 3; i++) assert.equal(chama(t, `a${i}`, { command: "x" }), undefined);
	const r = chama(t, "a3", { command: "x" });
	assert.equal(r?.block, true);
	assert.match(r?.reason ?? "", /abordagem/i);
	assert.ok(t.log().some((l) => l.source === "detector" && l["error.type"] === "tool-em-laco-bloqueio"));
	assert.equal(chama(t, "b0", { command: "y" }), undefined);
	const off = cria({ NYCODE_DIAG_TOOL_LACO_BLOQUEIO: "0" });
	off.start();
	for (let i = 0; i < 10; i++) assert.equal(chama(off, `c${i}`, { command: "x" }), undefined);
});
