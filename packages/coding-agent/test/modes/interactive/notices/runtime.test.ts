// Behavior of the notices runtime: cause table, /reload screen, chips, meter and neutral boxes.
import assert from "node:assert/strict";
import { type Component, Container } from "@nycode/tui";
import { afterEach, beforeEach, test, vi } from "vitest";
import { noticeColors, reducedMotion, writeGlobal } from "../../../../src/modes/interactive/notices/base.ts";
import {
	BOX_MARK,
	compactedSession,
	compactedText,
	neutralBox,
	untrustedProject,
} from "../../../../src/modes/interactive/notices/boxes.ts";
import { classifyCause, errorBlock, retryLine } from "../../../../src/modes/interactive/notices/causes.ts";
import { translateSummary } from "../../../../src/modes/interactive/notices/compaction.ts";
import {
	clearScreen,
	dotBrightness,
	noticeChips,
	reloaded,
	reloading,
} from "../../../../src/modes/interactive/notices/reload.ts";
import { theme } from "../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

const ANSI = /\x1b\[[0-9;:]*m/g;
const plain = (ls: readonly string[]) => ls.map((l) => l.replace(ANSI, "")).join("\n");

beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
	vi.stubEnv("COLORTERM", "truecolor");
	vi.stubEnv("NO_PROGRESS", "");
	vi.stubEnv("NYCODE_REDUCED_MOTION", "");
	initTheme("dark");
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

function host() {
	const renders: boolean[] = [];
	const fixedChildren: Array<{ render: (w: number) => string[]; invalidate(): void }> = [
		{ render: () => ["cabeçalho"], invalidate() {} },
		{ render: () => ["chat"], invalidate() {} },
		{ render: () => ["rodapé"], invalidate() {} },
	];
	const editorContainer = new Container();
	const ui = {
		requestRender: (f?: boolean) => renders.push(!!f),
		children: [...fixedChildren, editorContainer] as Component[],
		terminal: { rows: 10, columns: 80 },
	};
	return { chatContainer: new Container(), editorContainer, ui, outputPad: 1, renders };
}

test("classifyCause: status HTTP, palavras-chave e texto livre; retryLine e errorBlock usam a causa", () => {
	assert.equal(classifyCause('429 {"error":{"type":"rate_limit_error","message":"m"}}').id, "limite");
	assert.equal(classifyCause("401: x").id, "conta");
	assert.equal(
		classifyCause('OAuth refresh failed for anthropic: status=400; body={"error": "invalid_grant"}; stack=Error').id,
		"conta",
	);
	assert.equal(classifyCause("503 down").id, "fora");
	assert.equal(classifyCause("fetch failed").id, "rede");
	assert.equal(classifyCause("422 bad").code, "422");
	assert.equal(classifyCause(undefined).id, "outro");
	// Provider failures from diag.jsonl that read as "falha no nycode" (same table as extensions/notify/turn-outcome.ts).
	assert.equal(classifyCause("Codex error: The usage limit has been reached").id, "limite");
	assert.equal(classifyCause("Devin rejected the request as invalid (invalid_argument).").id, "pedido");
	assert.equal(classifyCause("Devin stream stalled for 120s (timeout)").id, "fora");
	assert.match(retryLine("429", 2, 5, 7, "escape"), /nova tentativa em 7s · 2 de 5 · esc cancela/);
	const blockLines = errorBlock(
		"overloaded",
		(_c, s) => s,
		(s) => s,
		{ attempts: 3, seconds: 9 },
	);
	assert.match(blockLines.at(1) ?? "", /Tentei 3 vezes em 9s e parei/);
});

test("dotBrightness acende em sequência, segura e apaga junto", () => {
	assert.equal(dotBrightness(0, 0), 0);
	assert.equal(dotBrightness(0, 300), 1);
	assert.equal(dotBrightness(2, 1100) > 0.9, true);
	assert.equal(dotBrightness(1, 1500), 0);
});

test("reloading: palavra e pontos no centro; clearScreen esconde os filhos e libera quando a tela estabiliza", () => {
	let nowMs = 0;
	const comp = reloading(host(), theme) as Component & { frame?: () => void };
	assert.ok(comp);
	const rendered = comp.render(80);
	assert.match(plain(rendered), /recarregando/);
	assert.equal(rendered.length, 10);
	const h = host();
	const screen = clearScreen(h, () => false, { nowMs: () => nowMs, smooth: false, frame: () => ["carga"], t0: 0 });
	nowMs = 100;
	screen.tick();
	assert.equal(screen.released(), false);
	assert.deepEqual(h.ui.children?.[1]?.render(80), []);
	for (let i = 0; i < 40; i++) {
		nowMs += 100;
		screen.tick();
	}
	assert.equal(screen.released(), true);
	assert.deepEqual(h.ui.children?.[1]?.render(80), ["chat"]);
});

test("reloaded desenha o divisor com a hora e a confiança salva", () => {
	vi.stubEnv("NYCODE_REDUCED_MOTION", "1");
	const h = host();
	writeGlobal(Symbol.for("nycode:recarga"), { desde: performance.now(), avisos: [{ dist: 1 }] });
	reloaded(h, theme, true);
	const txt = plain(h.chatContainer.render(100));
	assert.match(txt, /recarregado/);
	assert.match(txt, /confiança do projeto salva/);
	assert.ok(h.renders.length > 0);
});

test("noticeChips só reconhece regras/memória; neutralBox desenha a pílula e o texto simples", () => {
	const C = noticeColors(theme);
	assert.ok(C);
	assert.equal(noticeChips("outra coisa", C), undefined);
	const chips = noticeChips("⚖  regras  2 globais · /rules", C);
	assert.ok(chips);
	assert.match(
		chips(60)
			.map((c) => c.c)
			.join(""),
		/Regras: 2 globais · \/rules/,
	);
	const h = host();
	assert.equal(neutralBox(h, theme, `${BOX_MARK}⚖  memória  nenhuma`, "info"), true);
	assert.equal(neutralBox(h, theme, `${BOX_MARK}${BOX_MARK}Atenção:\ndetalhe`, "info"), true);
	assert.equal(neutralBox(h, theme, "comum", "info"), false);
	assert.equal(neutralBox(h, theme, `${BOX_MARK}x`, "error"), false);
	assert.match(plain(h.chatContainer.render(100)), /Atenção/);
});

test("neutralBox entrega o cartão de limite da espera ativa e esconde o erro vermelho que ele cobre", () => {
	const h = host();
	let encerrado = false;
	const card = {
		erro: "429 limite",
		hora: "10:00",
		encerrado: () => encerrado,
		linhas: () => ["espera de limite", "segunda"],
	};
	writeGlobal(Symbol.for("nycode:cartao-limite"), card);
	assert.equal(neutralBox(h, theme, `${BOX_MARK}${BOX_MARK}x`, "info"), true);
	assert.match(plain(h.chatContainer.render(100)), /espera de limite/);
	encerrado = true;
	assert.match(plain(h.chatContainer.render(100)), /segunda/);
	writeGlobal(Symbol.for("nycode:cartao-limite"), undefined);
});

test("compactedSession e untrustedProject: medidor com bolhas, linha de texto sem truecolor", () => {
	const h = host();
	compactedSession(h, theme, 12);
	assert.match(plain(h.chatContainer.render(100)), /compactada .*\+2.*12 vezes/s);
	assert.match(plain(h.chatContainer.render(100)), /\/new recomeça limpo/);
	assert.match(
		compactedText(
			(_c, s) => s,
			(s) => s,
			1,
		),
		/1 vez/,
	);
	const txt = untrustedProject(h, theme);
	assert.match(plain(txt.render(120)), /projeto não confiável/);
	assert.equal(reducedMotion(), false);
	vi.stubEnv("TERM", "dumb");
	assert.equal(reducedMotion(), true);
});

// U03-F25-004: without the fix a heading named like an inherited Object key ("constructor") came back as function source.
test("translateSummary leaves headings named like inherited object keys alone", () => {
	assert.equal(translateSummary("## constructor\n\nx"), "## constructor\n\nx");
	assert.equal(translateSummary("### toString"), "### toString");
});

test("translateSummary traduz só títulos exatos, tira o espaço final e as linhas em branco seguintes, em tempo linear", () => {
	assert.equal(translateSummary("## Done\n\n\nNext"), "## Feito\nNext");
	assert.equal(
		translateSummary("a\n## Goal \t\n  \n\n- item\n## Nope  \n\n"),
		"a\n## Objetivo\n- item\n## Nope  \n\n",
	);
	assert.equal(translateSummary("#### Done\n"), "#### Done\n");
	assert.equal(translateSummary("<read-files>\nx\n</read-files>"), "### Arquivos lidos\nx\n");
	const t0 = performance.now();
	translateSummary(`## ${" ".repeat(50000)}x`);
	assert.ok(performance.now() - t0 < 500);
});
