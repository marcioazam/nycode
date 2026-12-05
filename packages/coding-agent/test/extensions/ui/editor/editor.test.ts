import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { visibleWidth } from "@nycode/tui";
import * as fc from "fast-check";
import { afterAll, afterEach, beforeEach, test, vi } from "vitest";
import { activeSubscriberCount, tique } from "../../../../src/extensions/transcript-rendering/motion/motion.ts";
import * as m from "../../../../src/extensions/ui/editor.ts";

// The animations read TERM: pin it so the suite does not depend on the shell it runs in.
beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

const tmp = mkdtempSync(join(tmpdir(), "ui-editor-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const theme = { borderColor: (s: string) => s, selectList: {} };
const kb = { matches: () => false };
let renders = 0;
const tui = {
	requestRender() {
		renders++;
	},
	terminal: { rows: 24, columns: 80 },
};
function editor(vim: { enabled: boolean }, name?: string) {
	const e = new m.UiEditor(tui as never, theme as never, kb as never, vim, () => name);
	const submitted: string[] = [];
	e.onSubmit = (t: string) => submitted.push(t);
	return { e, submitted };
}

type EventHandler = (...args: unknown[]) => unknown;
type CommandDef = { handler: (args: string, ctx: unknown) => Promise<void> | void };
type EditorFactory = (t: unknown, th: unknown, k: unknown) => m.UiEditor;
type HistoryComp = { render(w: number): string[]; handleInput(d: string): void };
type HistoryOpts = { overlay?: boolean };

function setup(opts: { hasUI?: boolean; other?: boolean; settings?: Record<string, unknown> } = {}) {
	const handlers: Record<string, EventHandler> = {};
	const cmds: Record<string, CommandDef> = {};
	const notes: string[] = [];
	let factory: EditorFactory | undefined;
	const renders = 0;
	let named: string | undefined;
	m.default({
		on: (n: string, h: EventHandler) => {
			handlers[n] = h;
		},
		getSettings: () => opts.settings ?? {},
		registerCommand: (n: string, c: CommandDef) => {
			cmds[n] = c;
		},
		setSessionName: (n: string) => {
			named = n;
		},
		getSessionName: () => named,
	} as never);
	const ctx = {
		hasUI: opts.hasUI ?? true,
		ui: {
			getEditorComponent: () => (opts.other ? () => ({}) : undefined),
			setEditorComponent: (f: EditorFactory | undefined) => {
				factory = f;
			},
			notify: (msg: string, l: string) => notes.push(`${l}:${msg}`),
		},
	};
	return {
		handlers,
		cmds,
		notes,
		ctx,
		factory: () => factory,
		renders: () => renders,
		named: () => named,
		setRawName: (n: string | undefined) => {
			named = n;
		},
	};
}

const flush = () => new Promise((r) => setImmediate(r));
const hist = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s };

function historyCtx(s: ReturnType<typeof setup>, branchText: string, sessionDir = tmp) {
	let comp: HistoryComp | undefined;
	let opts: HistoryOpts | undefined;
	let finish: ((v: unknown) => void) | undefined;
	(s.ctx as Record<string, unknown>).sessionManager = {
		getBranch: () => [{ type: "message", message: { role: "user", content: branchText } }],
		getSessionDir: () => sessionDir,
	};
	(s.ctx.ui as Record<string, unknown>).custom = (
		f: (t: unknown, h: unknown, k: unknown, r: (v: unknown) => void) => HistoryComp,
		o: HistoryOpts,
	) =>
		new Promise((res) => {
			finish = res;
			opts = o;
			comp = f(tui, hist, kb, res);
		});
	return { comp: () => comp, opts: () => opts, finish: () => finish };
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b_[^\x07]*\x07/g, "");

// Cápsula: antes réguas retas `───`; agora as pontas viram cantos `╮` e `╯`.

// --- compatibilidade Claude Code ---
function compatEditor(busy = false) {
	const renders: Array<boolean | undefined> = [];
	const t = { requestRender: (f?: boolean) => renders.push(f), terminal: { rows: 24, columns: 80 } };
	const notes: string[] = [];
	const aborted: number[] = [];
	const e = new m.UiEditor(t as never, theme as never, kbWith([]) as never, { enabled: false }, () => undefined, {
		busy: () => busy,
	});
	const submitted: string[] = [];
	e.compat = {
		abort: () => aborted.push(1),
		notify: (x: string) => notes.push(x),
		hasCommand: (n: string) => n === "registrado",
	};
	e.onSubmit = (x: string) => submitted.push(x);
	return { e, submitted, notes, aborted, renders };
}
const kbWith = (ids: string[]) => ({ matches: (_d: string, id: string) => ids.includes(id) });

test("readState tolera ausente, corrompido e não-objeto", () => {
	const p = join(tmp, "state", "ui-state.json");
	assert.deepEqual(m.readState(p), {});
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, JSON.stringify({ outra: 1 }));
	assert.deepEqual(m.readState(p), { outra: 1 });
	writeFileSync(p, "{corrompido");
	assert.deepEqual(m.readState(p), {});
	writeFileSync(p, "[1]");
	assert.deepEqual(m.readState(p), {});
});
test("nameLabel", () => {
	assert.equal(m.nameLabel(undefined, 80), undefined);
	assert.equal(m.nameLabel("nome", 10), undefined);
	const fitLine = m.nameLabel("nome", 80);
	assert.ok(fitLine);
	assert.equal(fitLine.label, " nome ");
	assert.equal(fitLine.rest, 80 - 6 - 3);
});
test("parseRemaps: só par de duas teclas imprimíveis → exatamente <Esc>", () => {
	assert.deepEqual(m.parseRemaps({ jj: "<Esc>", jk: "<Esc>", abc: "<Esc>", k: "<Esc>", " j": "<Esc>" }), ["jj", "jk"]);
	assert.deepEqual(m.parseRemaps({ jj: "foo", kk: "<esc>", xx: 1, yy: null }), []);
	assert.deepEqual(m.parseRemaps(["jj"]), []);
	assert.deepEqual(m.parseRemaps("jj"), []);
	assert.deepEqual(m.parseRemaps(undefined), []);
});
test("? com editor vazio abre /hotkeys; com texto digita", () => {
	const { e, submitted } = editor({ enabled: false });
	e.handleInput("?");
	assert.deepEqual(submitted, ["/hotkeys"]);
	e.handleInput("x");
	e.handleInput("?");
	assert.equal(e.getText(), "x?");
	assert.deepEqual(submitted, ["/hotkeys"]);
});
test("? com editor vazio: se o painel de atalhos abre, não vai ao /hotkeys; o caractere devolvido entra no texto", () => {
	const { e, submitted } = editor({ enabled: false });
	let devolver: ((s: string) => void) | undefined;
	e.compat = {
		openShortcuts: (insert: (s: string) => void) => {
			devolver = insert;
			return true;
		},
	};
	e.handleInput("?");
	assert.deepEqual(submitted, []);
	const antes = renders;
	assert.ok(devolver);
	devolver("a");
	assert.equal(e.getText(), "a");
	assert.ok(renders > antes, "a letra devolvida pede redesenho (sem isso ela só aparece na tecla seguinte)");
	e.compat = { openShortcuts: () => false }; // indisponível: cai no /hotkeys
	e.setText("");
	e.handleInput("?");
	assert.deepEqual(submitted, ["/hotkeys"]);
});
test("vim: Esc → normal, x apaga, i volta, indicador na borda; desligado sem indicador", () => {
	const vim = { enabled: true };
	const { e } = editor(vim);
	for (const c of "abc") e.handleInput(c);
	e.handleInput("\x1b");
	assert.equal(e.mode, "normal");
	assert.ok((e.render(40).at(-1) ?? "").includes("NORMAL"));
	e.handleInput("0");
	e.handleInput("x");
	assert.equal(e.getText(), "bc");
	e.handleInput("z");
	assert.equal(e.getText(), "bc");
	e.handleInput("?"); // em normal, ? não abre hotkeys
	e.handleInput("i");
	const bottomAfterInsert = e.render(40).at(-1) ?? "";
	assert.ok(!bottomAfterInsert.includes("NORMAL") && !bottomAfterInsert.includes("INSERT")); // insert é o padrão: silêncio
	vim.enabled = false;
	e.handleInput("\x1b");
	assert.equal(e.mode, "insert");
	assert.ok(!(e.render(40).at(-1) ?? "").includes("INSERT"));
});
test("borda superior mostra o nome da sessão quando cabe", () => {
	assert.ok((editor({ enabled: false }, "minha-sessao").e.render(60)[0] ?? "").includes("minha-sessao"));
	assert.ok(!(editor({ enabled: false }).e.render(60)[0] ?? "").includes("minha-sessao"));
});
test("/rename define e mostra o nome", async () => {
	const s = setup();
	await s.cmds.rename?.handler(" novo ", s.ctx);
	assert.equal(s.named(), "novo");
	await s.cmds.rename?.handler("", s.ctx);
	assert.deepEqual(s.notes, ["info:Sessão renomeada para “novo”", "info:Sessão: novo"]);
	const t = setup();
	await t.cmds.rename?.handler("", t.ctx);
	assert.match(t.notes[0] ?? "", /sem nome/);
});
test("editorMode: sem /vim; só editorMode=vim liga o modo modal (Esc → normal), normal e ausente não", () => {
	const off = setup({ hasUI: false });
	off.handlers.session_start?.({}, off.ctx);
	assert.equal(off.factory(), undefined);
	const modo = (settings: Record<string, unknown>) => {
		const s = setup({ settings });
		assert.equal(s.cmds.vim, undefined);
		s.handlers.session_start?.({}, s.ctx);
		const f = s.factory();
		assert.ok(f);
		const ed = f(tui, theme, kb);
		assert.ok(ed instanceof m.UiEditor);
		ed.handleInput("\x1b");
		return ed.mode;
	};
	assert.equal(modo({ editorMode: "vim" }), "normal");
	assert.equal(modo({ editorMode: "normal" }), "insert");
	assert.equal(modo({}), "insert");
	// o valor antigo de /vim em ui-state.json é ignorado
	const file = join(tmp, "legacy-vim.json");
	writeFileSync(file, JSON.stringify({ vim: true }));
	process.env.NYCODE_UI_STATE = file;
	try {
		assert.equal(modo({}), "insert");
	} finally {
		delete process.env.NYCODE_UI_STATE;
	}
});
test("Ctrl+S: guarda, devolve e troca; borda mostra o rascunho; vale no modo normal do vim", () => {
	const vim = { enabled: true };
	const { e } = editor(vim);
	e.handleInput("\x13"); // vazio sem guardado: nada
	assert.equal(e.stash, undefined);
	for (const c of "abc") e.handleInput(c);
	e.handleInput("\x13");
	assert.equal(e.getText(), "");
	assert.equal(e.stash, "abc");
	assert.ok((e.render(60)[0] ?? "").includes("rascunho"));
	e.handleInput("\x13");
	assert.equal(e.getText(), "abc");
	assert.equal(e.stash, undefined);
	assert.ok(!(e.render(60)[0] ?? "").includes("rascunho"));
	e.handleInput("\x13"); // guarda
	for (const c of "xy") e.handleInput(c);
	e.handleInput("\x1b"); // modo normal
	e.handleInput("\x13"); // troca
	assert.equal(e.getText(), "abc");
	assert.equal(e.stash, "xy");
});
test("borda: rascunho junto do nome da sessão e sem espaço em borda estreita", () => {
	const { e } = editor({ enabled: false }, "minha-sessao");
	e.handleInput("a");
	e.handleInput("\x13");
	const top = e.render(70)[0] ?? "";
	assert.ok(top.includes("minha-sessao") && top.includes("rascunho"));
	assert.ok(!(e.render(14)[0] ?? "").includes("rascunho"));
});
test("Ctrl+C com texto vai ao histórico (↑ devolve); vazio não adiciona", () => {
	const { e } = editor({ enabled: false });
	e.handleInput("\x03"); // vazio: nada no histórico
	for (const c of "rascunho") e.handleInput(c);
	e.handleInput("\x03"); // o editor nativo do app é quem limpa; aqui o histórico já tem o texto
	e.setText("");
	e.handleInput("\x1b[A");
	assert.equal(e.getText(), "rascunho");
});
test("Ctrl+R chama openHistory fora do vim e em insert; em vim normal faz redo (/ abre histórico); sem callback é ignorado", () => {
	const { e } = editor({ enabled: true });
	e.handleInput("\x12");
	let n = 0;
	e.openHistory = () => {
		n++;
	};
	e.handleInput("\x12"); // insert mode: abre histórico
	assert.equal(n, 1);
	e.handleInput("\x1b"); // normal mode: Ctrl+R vai ao Vim (redo), não abre histórico
	e.handleInput("\x12");
	assert.equal(n, 1);
	e.handleInput("/"); // em normal mode, / abre histórico
	assert.equal(n, 2);
	const plain = editor({ enabled: false });
	let m2 = 0;
	plain.e.openHistory = () => {
		m2++;
	};
	plain.e.handleInput("\x12");
	assert.equal(m2, 1);
});
test("Ctrl+R abre o overlay com o ctx mais novo; Enter põe o prompt sem enviar; Esc não muda", async () => {
	const s = setup();
	s.handlers.session_start?.({}, s.ctx);
	const f = s.factory();
	assert.ok(f);
	const ed = f(tui, theme, kb);
	const submitted: string[] = [];
	ed.onSubmit = (t: string) => submitted.push(t);
	const stale = historyCtx(s, "antigo");
	s.handlers.session_start?.({}, s.ctx); // /new: editor já existe, ctx novo
	const h = historyCtx(s, "do ramo atual");
	ed.handleInput("\x12");
	ed.handleInput("\x12"); // reentrada ignorada
	await flush();
	assert.equal(h.opts()?.overlay, true);
	assert.equal(stale.comp(), undefined);
	const comp1 = h.comp();
	assert.ok(comp1);
	assert.ok(comp1.render(60).join("\n").includes("do ramo atual"));
	comp1.handleInput("\r");
	await flush();
	assert.equal(ed.getText(), "do ramo atual");
	assert.deepEqual(submitted, []);
	ed.setText("mantido");
	ed.handleInput("\x12");
	await flush();
	const comp2 = h.comp();
	assert.ok(comp2);
	comp2.handleInput("\x1b");
	await flush();
	assert.equal(ed.getText(), "mantido");
});
test("Ctrl+R: falha do overlay vira aviso e libera nova abertura; sem ctx não faz nada", async () => {
	const s = setup();
	const ed0 = new m.UiEditor(tui as never, theme as never, kb as never, { enabled: false }, () => undefined);
	s.handlers.session_start?.({}, s.ctx);
	const f = s.factory();
	assert.ok(f);
	const ed = f(tui, theme, kb);
	ed.handleInput("\x12"); // sem sessionManager/custom: custom lança
	await flush();
	assert.match(s.notes.at(-1) ?? "", /^warning:Histórico indisponível/);
	const h = historyCtx(s, "ok");
	ed.handleInput("\x12");
	await flush();
	assert.ok(h.comp());
	h.finish()?.(undefined);
	const bare = setup();
	bare.handlers.session_start?.({}, { hasUI: false });
	assert.equal(ed0.openHistory, undefined);
});
test("régua de cima: rascunho diz a tecla que devolve; estreita encurta", () => {
	const { e } = editor({ enabled: false });
	e.handleInput("a");
	e.handleInput("\x13");
	assert.ok((e.render(70)[0] ?? "").endsWith(" rascunho guardado · ctrl+s devolve ──╮"));
	assert.ok((e.render(30)[0] ?? "").endsWith(" rascunho ──╮"));
	for (const w of [70, 30, 14]) assert.equal(strip(e.render(w)[0] ?? "").length, w);
});
test("régua de baixo: shell, fora do contexto, NORMAL, apagado e dica de fila; padrão é régua lisa", () => {
	assert.equal(m.shellLabel("texto"), undefined);
	assert.equal(m.shellLabel(" !ls"), "shell");
	assert.equal(m.shellLabel("!!ls"), "shell · fora do contexto");
	let busy = false;
	const vim = { enabled: false };
	const e = new m.UiEditor(tui as never, theme as never, kb as never, vim, () => undefined, {
		dim: (s: string) => `<${s}>`,
		busy: () => busy,
	});
	const bottom = (w = 70) => e.render(w).at(-1) ?? "";
	const lisa = (w: number) => `╰${"─".repeat(w - 2)}╯`;
	assert.equal(bottom(), lisa(70));
	for (const c of "oi") e.handleInput(c);
	assert.equal(bottom(), lisa(70)); // ocioso com texto: nada
	busy = true;
	assert.ok(bottom().endsWith(" ⏎ <entra no próximo passo ·> ctrl+⏎ <envia agora> ──╯"));
	assert.ok(bottom(36).endsWith(" ⏎ <entra na fila> ──╯"));
	assert.equal(bottom(20), lisa(20));
	busy = false; // ocupado, Ctrl+C interrompe o agente em vez de apagar
	e.handleInput("\x03");
	e.setText(""); // o app nativo é quem limpa
	assert.ok(bottom().endsWith(" <apagado ·> ↑ <recupera> ──╯"));
	e.handleInput("!");
	assert.ok(bottom().endsWith(" shell ──╯") && !bottom().includes("apagado")); // some na próxima tecla
	e.handleInput("!");
	assert.ok(bottom().endsWith(" shell · fora do contexto ──╯"));
	vim.enabled = true;
	e.handleInput("\x1b");
	assert.ok(bottom().endsWith(" shell · fora do contexto< · >NORMAL ──╯"));
	assert.equal(strip(bottom()).length, 70);
});
test("fábrica liga dim ao tema e busy ao isIdle do contexto atual", () => {
	const s = setup();
	(s.ctx.ui as Record<string, unknown>).theme = { fg: (c: string, t: string) => `<${c}:${t}>` };
	(s.ctx as Record<string, unknown>).isIdle = () => false;
	s.handlers.session_start?.({}, s.ctx);
	const f = s.factory();
	assert.ok(f);
	const ed = f(tui, theme, kb);
	ed.handleInput("x");
	assert.ok((ed.render(100).at(-1) ?? "").includes("<dim:envia agora>"));
});
test("Ctrl+X Ctrl+E e Ctrl+X Enter usam as ações nativas sem copiar o prefixo", () => {
	const { e } = compatEditor();
	const seen: string[] = [];
	e.onExtensionShortcut = (data: string) => {
		seen.push(data);
		return true;
	};
	assert.equal(e.handleClaudeChord("\x05", 100), true);
	assert.equal(e.handleClaudeChord("\r", 100), true);
	assert.equal(e.handleClaudeChord("z", 100), false);
	assert.deepEqual(seen, ["\x07", "\x11"]);
});
test("Ctrl+X Ctrl+K exige duas confirmações em 3 s e usa somente o fleet da sessão", () => {
	const key = Symbol.for("nycode.fleet.source");
	const old = Reflect.get(globalThis, key);
	const stopped: string[] = [];
	try {
		Reflect.set(globalThis, key, {
			source: {
				list: () => [{ id: "a", state: "running" }],
				stop: (id: string) => {
					stopped.push(id);
					return "stopping";
				},
				detachForeground: () => 1,
			},
		});
		const { e, notes } = compatEditor();
		e.handleClaudeChord("\x0b", 100);
		assert.deepEqual(stopped, []);
		e.handleClaudeChord("\x0b", 3200); // expirou: confirma de novo, não cancela
		assert.deepEqual(stopped, []);
		e.handleClaudeChord("\x0b", 3300);
		assert.deepEqual(stopped, ["a"]);
		assert.match(notes.at(-1) ?? "", /1 cancelamento/);
		assert.equal(e.handleClaudeChord("\x02", 3400), true);
		assert.match(notes.at(-1) ?? "", /1 chamada/);
		Reflect.set(globalThis, key, { source: {} });
		e.handleClaudeChord("\x0b", 3500);
		e.handleClaudeChord("\x0b", 3600);
		assert.match(notes.at(-1) ?? "", /falhou/);
		e.handleClaudeChord("\x02", 3700);
		assert.match(notes.at(-1) ?? "", /falhou/);
	} finally {
		if (old === undefined) Reflect.deleteProperty(globalThis, key);
		else Reflect.set(globalThis, key, old);
	}
});

const MODES_SLOT = Symbol.for("nycode.permission-modes");

function _withController(cycle: () => unknown, run: () => void) {
	const g = globalThis as Record<symbol, unknown>;
	const old = g[MODES_SLOT];
	g[MODES_SLOT] = {
		current: () => "default",
		cycle,
		select: () => ({ ok: true }),
		setBypass: () => ({ ok: true }),
		status: () => "",
	}; // slot com setBypass (bypass-orthogonal.md)
	try {
		run();
	} finally {
		if (old === undefined) delete g[MODES_SLOT];
		else g[MODES_SLOT] = old;
	}
}

// `❯` no começo da caixa de entrada (antes só o cursor em bloco), alinhado ao `❯` das mensagens enviadas.
// Cápsula: antes ` ❯ texto` e continuação em 3 colunas; agora `│ ❯ texto`, continuação em 4, `│` no fim.

// A régua do composer (barra de envio) fica no ciano do sistema; o modo shell mantém a cor do Nycode (magenta).

// O ciano marca onde está o foco; a régua só fica ciano com o composer focado e nenhuma tab focada.

// Onda 10, P18: o editor vazio lembra as três portas; some na primeira tecla, sem mudar a largura.

// Cápsula: a borda respira entre a régua e o ciano enquanto o agente trabalha e fica âmbar
// parada quando o turno está sem resposta; fora do turno, a cor de sempre.

// U7: o getter borderColor roda várias vezes por quadro; o texto (join de todas as linhas) e o respiro valem uma vez por render().

test("U02-EXT38-008: nameLabel and /rename strip terminal escape and control sequences", async () => {
	const lbl = m.nameLabel("\x1b]2;pwn\x07sess\x1b[31m\n\tname", 80);
	assert.ok(lbl);
	assert.ok(!/[\x00-\x1f\x7f]/.test(lbl.label));
	assert.ok(lbl.label.includes("sess") && lbl.label.includes("name"));

	const s = setup();
	await s.cmds.rename?.handler("\x1b]2;evil\x07prod\x1b[31m\r\n", s.ctx);
	assert.equal(s.named(), "prod");
	assert.equal(s.notes.at(-1), "info:Sessão renomeada para “prod”");

	s.setRawName("\x1b[31mraw\x07name");
	await s.cmds.rename?.handler("", s.ctx);
	assert.equal(s.notes.at(-1), "info:Sessão: rawname");
});

test("U02-EXT38-010: session_shutdown disposes active UiEditor animation subscriptions", () => {
	const FOCO = Symbol.for("nycode:foco");
	const g = globalThis as Record<symbol, unknown>;
	const savedFocus = g[FOCO];
	const beforeSubs = activeSubscriberCount();
	let ed: m.UiEditor | undefined;
	try {
		g[FOCO] = true;
		const s = setup();
		(s.ctx as Record<string, unknown>).isIdle = () => false;
		(s.ctx.ui as Record<string, unknown>).theme = {
			fg: (_c: string, t: string) => t,
			getFgAnsi: () => "\x1b[38;2;0;200;200m",
		};
		s.handlers.session_start?.({}, s.ctx);
		const f = s.factory();
		assert.ok(f);
		ed = f(tui, theme, kb);
		ed.render(60);
		assert.ok(activeSubscriberCount() > beforeSubs);
		const rendersBefore = renders;
		tique(performance.now() + 1_000);
		assert.ok(renders > rendersBefore);

		s.handlers.session_shutdown?.({}, s.ctx);
		assert.equal(activeSubscriberCount(), beforeSubs);
		const rendersAfterShutdown = renders;
		tique(performance.now() + 2_000);
		assert.equal(renders, rendersAfterShutdown);
	} finally {
		ed?.dispose();
		g[FOCO] = savedFocus;
	}
});

test("property: parseRemaps and nameLabel preserve structural and terminal-safety invariants", () => {
	fc.assert(
		fc.property(fc.anything(), (value) => {
			const pairs = m.parseRemaps(value);
			for (const pair of pairs) {
				assert.equal([...pair].length, 2);
				assert.ok(!/[\x00-\x1f\x7f\s]/.test(pair));
			}
		}),
	);
	fc.assert(
		fc.property(fc.string({ maxLength: 120 }), fc.integer({ min: 0, max: 200 }), (name, width) => {
			const res = m.nameLabel(name, width);
			if (res !== undefined) {
				assert.ok(!/[\x00-\x1f\x7f]/.test(res.label));
				assert.ok(res.rest >= 12);
				assert.equal(visibleWidth(res.label) + res.rest + 3, width);
			}
		}),
	);
});
