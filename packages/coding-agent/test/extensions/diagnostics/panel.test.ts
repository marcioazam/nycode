import assert from "node:assert/strict";
import { visibleWidth } from "@nycode/tui";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { Achado } from "../../../src/extensions/diagnostics/doctor.ts";
import type { Registro } from "../../../src/extensions/diagnostics/issue-log.ts";
import type { Span } from "../../../src/extensions/diagnostics/observability/span-trail.ts";
import type { Aba, Acoes } from "../../../src/extensions/diagnostics/panel.ts";
import * as __d_painel from "../../../src/extensions/diagnostics/panel.ts";

// The rendering reads TERM: pin it so the suite does not depend on the shell it runs in.
beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

const m = __d_painel;

const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s };
const ENTER = "\r",
	DOWN = "\x1b[B",
	TAB = "\t";
/** Linha de corpo da moldura: `│` + conteúdo preenchido + `│`. */
const L = (txt: string, w: number) => txt.padEnd(w); // corpo sem moldura: preenchido com espaços até a largura
const miolo = (out: string[]) => out.slice(1, -1); // entre a régua do título e a de baixo

// A visão `problemas` (lista + detalhe) está em modal.test.ts; aqui ficam `eventos` e `saúde` dentro da mesma moldura.
const span = (o: Partial<Span> = {}): Span => ({
	traceId: "a".repeat(32),
	spanId: "b".repeat(16),
	nome: "execute_tool bash",
	tipo: "span",
	inicio: new Date(2026, 10, 14, 9, 5, 7).getTime(),
	fim: new Date(2026, 10, 14, 9, 5, 7).getTime() + 120,
	durMs: 120,
	attrs: { "gen_ai.tool.name": "bash" },
	...o,
});
function criaObs(spans: Span[], achados: Achado[] | undefined, altura = 16, aba?: Aba) {
	const acoes: Acoes = {
		lista: () => [],
		silenciar() {},
		reativar() {},
		limpar() {},
		caminhoLog: "~/x.jsonl",
		caminhoTrilha: "~/y/traces.jsonl",
		eventos: () => spans,
		resumo: () => ({
			spans: spans.length,
			erros: spans.filter((s) => s.erro).length,
			tokensEntrada: 1200,
			tokensSaida: 34,
		}),
		saude: () => achados,
	};
	return new m.PainelDiagnostico(
		theme,
		acoes,
		() => {},
		() => {},
		() => altura,
		aba,
		{},
	);
}

test("aba eventos: resumo, hora HH:MM:SS, nome, duração e marca de erro, em 100/80/40 colunas", () => {
	const spans = [span({ nome: "chat p/m", erro: "overloaded", durMs: 900 }), span()];
	for (const w of [100, 80, 40]) {
		const p = criaObs(spans, undefined, 16, "eventos");
		const out = p.render(w);
		for (const l of out) assert.ok(visibleWidth(l) <= w, `largura ${w}: ${l}`);
		const s = out.join("\n");
		assert.ok(
			s.includes(
				w >= 60
					? "2 eventos · 1 com erro · tokens 1200 entrada / 34 saída"
					: "2 eventos · 1 com erro · tok 1200/34",
			),
			`resumo em ${w}`,
		);
		assert.ok(s.includes("09:05:07"), `hora em ${w}`);
		assert.match(s, /❯ erro /, `marca de erro em ${w}`);
		assert.match(out[0] ?? "", /eventos/);
	}
	assert.match(
		criaObs(spans, undefined, 16, "eventos").render(100)[0] ?? "",
		/^── Diagnóstico ─+ +problemas +eventos +saúde +──$/,
	);
});

test("aba eventos: detalhe mostra atributos, erro e nycode.hook.stderr em várias linhas; s e l não agem", () => {
	const sp = span({
		nome: "nycode.hook PreToolUse",
		tipo: "evento",
		erro: "bloqueou",
		attrs: { "nycode.hook.exit_code": 2, "nycode.hook.stderr": "primeira\nsegunda" },
	});
	const p = criaObs([sp], undefined, 20, "eventos");
	p.handleInput("s");
	p.handleInput("l");
	p.handleInput("\r");
	const s = p.render(80).join("\n");
	assert.ok(
		s.includes("erro: bloqueou") &&
			s.includes("nycode.hook.exit_code: 2") &&
			s.includes("nycode.hook.stderr: primeira") &&
			s.includes("segunda"),
	);
	assert.ok(!s.includes("s silenciar") && !s.includes("l limpar"));
});

test("aba eventos vazia e aba saúde antes do /doctor", () => {
	assert.ok(criaObs([], undefined, 16, "eventos").render(80).join("\n").includes("Nenhum evento ainda"));
	for (const w of [100, 80, 40]) {
		const out = criaObs([], undefined, 16, "saúde").render(w);
		assert.ok(out.join("\n").includes("rode /doctor"));
		for (const l of out) assert.ok(visibleWidth(l) <= w);
	}
});

test("aba saúde: achados com ✓ ▲ ✕, detalhe e correção, rola e cabe em 100/80/40", () => {
	const achados: Achado[] = [
		{ id: "a", estado: "ok", titulo: "node 22" },
		{ id: "b", estado: "aviso", titulo: "wrapper fora de uso", correcao: "abra pelo ~/.local/bin/nycode" },
		{
			id: "c",
			estado: "erro",
			titulo: "sem credencial para p/m",
			detalhe: "nada em auth.json",
			correcao: "rode /login",
		},
	];
	for (const w of [100, 80, 40]) {
		const p = criaObs([], achados, 16, "saúde");
		const out = p.render(w);
		for (const l of out) assert.ok(visibleWidth(l) <= w, `largura ${w}`);
		const s = out.join("\n");
		assert.ok(s.includes("✕") && s.includes("▲") && s.includes("✓"));
		assert.ok(s.indexOf("sem credencial") < s.indexOf("wrapper") && s.indexOf("wrapper") < s.indexOf("node 22"));
		assert.ok(s.includes("rode /login"));
		assert.equal(out[1], L(" ✕ 1 erro · ▲ 1 aviso · ✓ 1 ok", w)); // resumo fixo na 1ª linha do corpo, na ordem da lista
		assert.ok(!out.slice(2).some((l) => /\d+ ok/.test(l)), "sem resumo repetido no fim");
	}
	const longa: Achado[] = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, estado: "ok", titulo: `item ${i}` }));
	const p = criaObs([], longa, 8, "saúde");
	assert.ok(p.render(80).length <= 8 && !p.render(80).join("\n").includes("item 29"));
	assert.equal(p.render(80)[1], L(" ✓ 30 verificações, nenhum problema", 80));
	for (let i = 0; i < 40; i++) p.handleInput("\x1b[B");
	const fim = p.render(80);
	assert.ok(fim.join("\n").includes("item 29") && fim.length <= 8);
	assert.equal(fim[1], L(" ✓ 30 verificações, nenhum problema", 80)); // continua fixo ao rolar
});

// --- revisão de UX das abas eventos/saúde (2026-11-14) ---
const PGDN = "\x1b[6~",
	PGUP = "\x1b[5~";
const _DICA = /↑↓|enter |tab visão|esc fechar|pgup/;
/** Itens das dicas na ordem: a linha de dicas (`tecla  verbo` separados por 4 espaços) logo acima da régua de baixo. */
const itensDica = (out: string[]) =>
	(out.at(-2) ?? "")
		.trim()
		.split(/ {4}/)
		.map((i) => i.replace(/ {2,}/g, " "));

test("dicas acima da régua de baixo: inteiras em 100 e 80, cortadas com … em 40; `tab visão` nas visões", () => {
	const saude = ["tab visão", "↑↓ rolar", "esc fechar", "pgup pgdn página"];
	for (const w of [100, 80]) {
		const out = criaObs([], [{ id: "a", estado: "ok", titulo: "x" }], 16, "saúde").render(w);
		assert.deepEqual(itensDica(out), saude, `itens em ${w}`);
	}
	for (const w of [100, 80, 40]) {
		const out = criaObs([], [{ id: "a", estado: "ok", titulo: "x" }], 16, "saúde").render(w);
		for (const l of out) assert.ok(visibleWidth(l) <= w, `largura ${w}`);
		assert.match(out.at(-1) ?? "", /^─+$/, "a última linha é a régua");
	}
	const estreito = criaObs([], [], 16, "saúde").render(40).at(-2) ?? "";
	assert.match(estreito, /…/, "em 40 a linha de dicas é cortada com …");
	const ev = criaObs([span()], undefined, 16, "eventos");
	assert.deepEqual(itensDica(ev.render(100)), ["enter detalhe", "tab visão", "esc fechar", "↑↓ escolher"]);
	ev.handleInput(ENTER);
	assert.deepEqual(itensDica(ev.render(100)), ["enter fechar detalhe", "↑↓ rolar", "esc fechar", "pgup pgdn página"]);
});

test("rodapé por visão: trilha completa e /doctor verifica de novo", () => {
	const p = criaObs([span()], [{ id: "a", estado: "ok", titulo: "x" }], 16, "eventos");
	assert.equal(p.render(100).at(-3), L(" trilha completa: ~/y/traces.jsonl", 100));
	p.handleInput(TAB);
	assert.equal(p.aba, "saúde");
	assert.equal(p.render(100).at(-3), L(" /doctor verifica de novo", 100));
	p.handleInput(TAB);
	assert.equal(p.aba, "problemas");
	assert.ok(!p.render(100).join("\n").includes("completa"));
});

const T1 = new Date(2026, 10, 14, 9, 5, 0).getTime();
const sp = (id: string, nome: string, fimS: number, o: Partial<Span> = {}): Span => ({
	traceId: "a".repeat(32),
	spanId: id,
	parentId: "raiz",
	nome,
	tipo: "span",
	inicio: T1,
	fim: T1 + fimS * 1000,
	durMs: fimS * 1000,
	attrs: {},
	...o,
});
const ev = (id: string, nome: string, fimS: number, attrs: Span["attrs"] = {}, o: Partial<Span> = {}): Span =>
	sp(id, nome, fimS, { tipo: "evento", inicio: T1 + fimS * 1000, durMs: 0, attrs, ...o });
const hk = (id: string, evento: string, fimS: number, code: number, ms: number, o: Partial<Span> = {}): Span =>
	ev(
		id,
		`nycode.hook ${evento}`,
		fimS,
		{
			"nycode.hook.command": "/x/y/bash-guard.sh --modo z",
			"nycode.hook.exit_code": code,
			"nycode.hook.duration_ms": ms,
			"nycode.hook.timed_out": false,
		},
		o,
	);
// mais novo primeiro, como `acoes.eventos()`
const TRILHA = [
	sp("A", "invoke_agent nycode", 50),
	sp("T", "turn", 49, { parentId: "A" }),
	hk("h3", "Stop", 48, 0, 31),
	ev("s3", "nycode.hook Status", 47, {
		"nycode.hook.command": "st",
		"nycode.hook.exit_code": 0,
		"nycode.hook.duration_ms": 2,
	}),
	sp("C", "chat p/m", 46, { parentId: "T", durMs: 900, erro: "overloaded" }),
	sp("t3", "execute_tool bash", 45, { parentId: "T", durMs: 120 }),
	sp("t2", "execute_tool bash", 44, { parentId: "T", durMs: 80 }),
	ev("s2", "nycode.hook Status", 43, {
		"nycode.hook.command": "st",
		"nycode.hook.exit_code": 0,
		"nycode.hook.duration_ms": 2,
	}),
	sp("t1", "execute_tool bash", 42, { parentId: "T", durMs: 70 }),
	sp("t0", "execute_tool read", 41, { parentId: "T", durMs: 5, erro: "erro na ferramenta" }),
	hk("h2", "PreToolUse", 40, 2, 9, { erro: "PreToolUse · bash-guard.sh · bloqueou (2) · 9 ms" }),
	hk("h1", "PreToolUse", 39, 1, 7, { erro: "x" }),
	ev(
		"s1",
		"nycode.hook Status",
		38,
		{ "nycode.hook.command": "st", "nycode.hook.exit_code": 3, "nycode.hook.duration_ms": 2 },
		{ erro: "x" },
	),
	ev(
		"h0",
		"nycode.hook Stop",
		37,
		{
			"nycode.hook.command": "lento",
			"nycode.hook.timed_out": true,
			"nycode.hook.exit_code": 1,
			"nycode.hook.duration_ms": 5000,
		},
		{ erro: "x" },
	),
	ev("i", "input", 36, { "nycode.input.chars": 4 }),
	sp("P", "execute_tool x", 35, { parentId: "fora-da-lista", durMs: 1 }),
];
/** Linhas de evento como `hora  marca  nome`: a marca é a palavra ok/erro da coluna de estado (• ou ✕ nos casos). */
const corpoEventos = (out: string[]) =>
	miolo(out)
		.filter((l) => /\d\d:\d\d:\d\d$/.test(l.trimEnd()))
		.map((l) => {
			const t = l.trimEnd();
			const hora = t.slice(-8);
			const marca = /^ (?:❯ )?erro/.test(t) || /^ {0,3}(❯ )?erro/.test(t) ? "✕" : "•";
			return `${hora}  ${marca}  ${t
				.slice(0, -8)
				.replace(/^(?: ❯ | {3})/, "")
				.slice(8)
				.trimEnd()}`;
		});

test("aba eventos: nomes de exibição, hora do fecho, recuo por profundidade, hooks pelos atributos, Status oculto e ×n", () => {
	const p = criaObs(TRILHA, undefined, 30, "eventos");
	const out = p.render(100);
	assert.equal(out[1], L(" 16 eventos · 6 com erro · tokens 1200 entrada / 34 saída", 100));
	assert.deepEqual(corpoEventos(out), [
		"09:05:50  •  agente · 50000 ms",
		"09:05:49  •    turno · 49000 ms",
		"09:05:48  •  hook Stop · bash-guard.sh · ok · 31 ms",
		"09:05:46  ✕      chat p/m · 900 ms · overloaded",
		"09:05:45  •      tool bash · 120 ms  ×3", // t3, t2 e t1: o Status oculto no meio não separa
		"09:05:41  ✕      tool read · 5 ms · erro na ferramenta",
		"09:05:40  ✕  hook PreToolUse · bash-guard.sh · bloqueou (2) · 9 ms",
		"09:05:39  ✕  hook PreToolUse · bash-guard.sh · saiu 1 · 7 ms",
		"09:05:38  ✕  hook Status · st · saiu 3 · 2 ms", // Status com falha continua na lista
		"09:05:37  ✕  hook Stop · lento · timeout · 5000 ms",
		"09:05:36  •  entrada",
		"09:05:35  •  tool x · 1 ms", // pai fora da lista: nível 0
	]);
	const horas = corpoEventos(out).map((l) => l.slice(0, 8));
	assert.deepEqual(horas, [...horas].sort().reverse(), "coluna de hora monotônica");
	assert.ok(!out.join("\n").includes("· 0 ms"));
	assert.equal(out.at(-3), L(" trilha completa: ~/y/traces.jsonl", 100));
});

test("aba eventos: recuo limitado a 3 níveis; 80 e 40 colunas cabem e mantêm a ordem", () => {
	const fundo = [
		sp("a", "invoke_agent nycode", 9),
		sp("b", "turn", 8, { parentId: "a" }),
		sp("c", "execute_tool c", 7, { parentId: "b" }),
		sp("d", "execute_tool d", 6, { parentId: "c" }),
		sp("e", "execute_tool e", 5, { parentId: "d" }),
	];
	const linhas = corpoEventos(criaObs(fundo, undefined, 20, "eventos").render(100));
	assert.deepEqual(
		linhas.map((l) => (/•( +)/.exec(l)?.[1]?.length ?? 0) - 2),
		[0, 2, 4, 6, 6],
	);
	for (const w of [80, 40]) {
		const out = criaObs(TRILHA, undefined, 30, "eventos").render(w);
		for (const l of out) assert.ok(visibleWidth(l) <= w, `${w}: ${l}`);
		const c = corpoEventos(out);
		assert.equal(c.length, 12);
		assert.ok(
			c[1]?.includes("•    turno") && c[4]?.includes("•      tool bash") && c[2]?.includes("hook Stop · bash-g"),
		);
		assert.ok(!out.join("\n").includes("Status · st · ok"));
	}
});

test("aba eventos: detalhe mantém o nome OTel na 1ª linha, sem `· 0 ms` em evento e com duração em span", () => {
	const p = criaObs(TRILHA, undefined, 30, "eventos");
	p.handleInput(ENTER);
	assert.ok(p.render(100).join("\n").includes("│ invoke_agent nycode · 09:05:50 · 50000 ms"));
	p.handleInput(ENTER);
	p.handleInput(DOWN);
	p.handleInput(DOWN);
	p.handleInput(ENTER);
	const s = p.render(100).join("\n");
	assert.ok(s.includes("│ nycode.hook Stop · 09:05:48") && !/09:05:48 · \d+ ms/.test(s));
	assert.ok(s.includes("nycode.hook.command: /x/y/bash-guard.sh --modo z"));
});

const CORRECAO = "corrija os arquivos de configuração listados e rode /doctor de novo";
const ACHADOS: Achado[] = [
	{ id: "config", estado: "erro", titulo: "config: a.json", correcao: CORRECAO },
	{ id: "config", estado: "erro", titulo: "config: b.json", correcao: CORRECAO },
	{ id: "crashes", estado: "aviso", titulo: "1 crash nas últimas 24 h", correcao: "veja os erros no /diagnostico" },
	{ id: "v", estado: "ok", titulo: "Nycode 1.5.2 · node v24.0.0", detalhe: "detalhe curto" },
];

test("aba saúde: resumo primeiro, bloco agrupado, recuos 3/4 na quebra em 100/80/40", () => {
	for (const w of [100, 80, 40]) {
		const out = criaObs([], ACHADOS, 30, "saúde").render(w);
		for (const l of out) assert.ok(visibleWidth(l) <= w, `${w}: ${l}`);
		assert.equal(out[1], L(" ✕ 2 erros · ▲ 1 aviso · ✓ 1 ok", w));
		const dentro = miolo(out);
		const corpo = dentro
			.slice(
				1,
				dentro.findIndex((l) => l.includes("/doctor verifica de novo")),
			)
			.map((l) => l.trimEnd());
		assert.equal(corpo[0], " ✕ config (2)"); // vizinhos com o mesmo id e a mesma correção viram um bloco
		assert.ok(corpo.includes("    a.json") && corpo.includes("    b.json"));
		assert.equal(corpo.filter((l) => l.includes("→")).length, 2); // uma correção por bloco
		const i = corpo.findIndex((l) => l.startsWith("    → corrija"));
		assert.ok(i > 0);
		if (w >= 80) assert.equal(corpo[i], `    → ${CORRECAO}`);
		else assert.match(corpo[i + 1] ?? "", /^ {4}\S/); // continuação da correção: 4 espaços
		for (const l of corpo)
			assert.ok(/^ [✕▲✓] /.test(l) || /^ {3}\S/.test(l) || /^ {4}\S/.test(l), `recuo em ${w}: ${l}`);
		assert.ok(corpo.includes(" ▲ 1 crash nas últimas 24 h") && corpo.includes("    detalhe curto"));
		assert.ok(out.includes(L(" /doctor verifica de novo", w)));
		assert.ok(out.join("\n").includes("e rode /doctor de novo") || w < 100);
	}
});

test("aba saúde: marcadores … linhas acima/abaixo e PgUp/PgDn com a página da aba", () => {
	const longa: Achado[] = Array.from({ length: 40 }, (_, i) => ({ id: `i${i}`, estado: "ok", titulo: `item ${i}` }));
	for (const w of [100, 80, 40]) {
		const p = criaObs([], longa, 12, "saúde");
		let o = p.render(w);
		assert.ok(o.length <= 12);
		assert.ok(
			o.some((l: string) => / … \d+ linhas abaixo/.test(l)) && !o.some((l: string) => l.includes("linhas acima")),
			`topo em ${w}`,
		);
		const visiveis = o.filter((l: string) => /item \d+/.test(l)).length;
		assert.ok(visiveis >= 3);
		p.handleInput(PGDN);
		o = p.render(w);
		assert.ok(
			o.some((l: string) => / … \d+ linhas acima/.test(l)) && o.some((l: string) => l.includes("linhas abaixo")),
			`meio em ${w}`,
		);
		const primeiro = Number(/item (\d+)/.exec(o.find((l: string) => /item \d+/.test(l)) ?? "")?.[1]);
		assert.ok(
			primeiro >= visiveis - 2 && primeiro <= visiveis,
			`PgDn anda uma página da aba (${primeiro} de ${visiveis}) em ${w}`,
		);
		for (let i = 0; i < 30; i++) p.handleInput(PGDN);
		o = p.render(w);
		assert.ok(
			o.join("\n").includes("item 39") && !o.some((l: string) => l.includes("linhas abaixo")) && o.length <= 12,
		);
		for (let i = 0; i < 30; i++) p.handleInput(PGUP);
		assert.ok(p.render(w).join("\n").includes("item 0"));
	}
});

test("S02R0-002: sanitizes ESC/CSI/OSC/DCS/C1 in event details, problem details, and log paths", () => {
	const HAS_CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
	const osc = "\x1b]52;c;QUFB\x07";
	const csi = "\x1b[2J\x1b[31m";
	const dcs = "\x1bP+q544e\x1b\\";
	const c1 = "\u009b31m\u009d0;pwn\u009c";
	const badSpan = span({
		nome: `execute_tool ${osc}bash${csi}`,
		erro: `${dcs}boom${c1}`,
		attrs: {
			[`key${osc}1`]: `line1${csi}ok\nline2${dcs}${c1}end`,
			"nycode.hook.stderr": `err${osc}tail`,
		},
	});
	const badReg: Registro = {
		ts: new Date(2026, 10, 14, 9, 5, 7).getTime(),
		ultimo: new Date(2026, 10, 14, 9, 5, 7).getTime(),
		sev: 17,
		fonte: `hook${osc}`,
		tipo: `err${csi}`,
		msg: `failed ${csi}now${osc}`,
		detalhe: `detail ${dcs}body\nsecond ${c1}line`,
		traceId: `tr${osc}123456`,
		spanId: `sp${csi}123456`,
		n: 1,
		visto: true,
		silencioso: false,
	};
	const acoes: Acoes = {
		lista: () => [badReg],
		silenciar() {},
		reativar() {},
		limpar() {},
		caminhoLog: `/tmp/${osc}x.jsonl`,
		caminhoTrilha: `/tmp/${csi}traces.jsonl`,
		eventos: () => [badSpan],
		resumo: () => ({ spans: 1, erros: 1, tokensEntrada: 10, tokensSaida: 5 }),
		saude: () => [{ id: "cfg", estado: "erro", titulo: `cfg ${osc}bad`, correcao: `fix ${csi}it` }],
	};

	const pEv = new m.PainelDiagnostico(
		theme,
		acoes,
		() => {},
		() => {},
		() => 30,
		"eventos",
		{},
	);
	const evList = pEv.render(120).join("\n");
	assert.equal(HAS_CTRL.test(evList), false, `events list leaked control chars: ${JSON.stringify(evList)}`);
	pEv.handleInput(ENTER);
	const evDetail = pEv.render(120).join("\n");
	assert.equal(HAS_CTRL.test(evDetail), false, `event detail leaked control chars: ${JSON.stringify(evDetail)}`);
	assert.ok(evDetail.includes("key1: line1ok"));
	assert.ok(evDetail.includes("line2end"));
	assert.ok(evDetail.includes("erro: boom"));

	const pProb = new m.PainelDiagnostico(
		theme,
		acoes,
		() => {},
		() => {},
		() => 30,
		"problemas",
		{},
	);
	const probSummary = pProb.render(120).join("\n");
	assert.equal(
		HAS_CTRL.test(probSummary),
		false,
		`problem summary leaked control chars: ${JSON.stringify(probSummary)}`,
	);
	pProb.handleInput(ENTER);
	const probRaw = pProb.render(120).join("\n");
	assert.equal(HAS_CTRL.test(probRaw), false, `problem raw leaked control chars: ${JSON.stringify(probRaw)}`);
	assert.ok(probRaw.includes("detail body"));
	assert.ok(probRaw.includes("second line"));
});

test("aba eventos: sanitiza causa desconhecida de cache miss e resolve caminhoTrilha com separador Windows", () => {
	const HAS_CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
	const acoes: Acoes = {
		lista: () => [],
		silenciar() {},
		reativar() {},
		limpar() {},
		caminhoLog: "C:\\Users\\u\\diag.jsonl",
		eventos: () => [span()],
		resumo: () => ({
			spans: 1,
			erros: 0,
			tokensEntrada: 10,
			tokensSaida: 5,
			cache: { "custom\x1b[31m\x1b]52;c;QQ==\x07key": 2 },
		}),
		saude: () => undefined,
	};
	const p = new m.PainelDiagnostico(
		theme,
		acoes,
		() => {},
		() => {},
		() => 20,
		"eventos",
		{},
	);
	const out = p.render(120).join("\n");
	assert.equal(HAS_CTRL.test(out), false);
	assert.ok(out.includes("customkey"));
	assert.ok(out.includes("C:\\Users\\u\\traces.jsonl"));
});
