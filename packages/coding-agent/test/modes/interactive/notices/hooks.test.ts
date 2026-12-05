// K17: the pt-BR notices at the upstream hook points; with NYCODE_AVISOS=0 the upstream texts come back unchanged.
import assert from "node:assert/strict";
import type { AssistantMessage } from "@nycode/ai";
import { Container, type TUI, visibleWidth } from "@nycode/tui";
import { afterEach, beforeEach, test, vi } from "vitest";
import { RetryStatusIndicator } from "../../../../src/modes/interactive/components/input-area/status-indicator.ts";
import { AssistantMessageComponent } from "../../../../src/modes/interactive/components/messages/assistant-message.ts";
import { CompactionSummaryMessageComponent } from "../../../../src/modes/interactive/components/messages/compaction-summary-message.ts";
import { writeGlobal } from "../../../../src/modes/interactive/notices/base.ts";
import * as notices from "../../../../src/modes/interactive/notices/index.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

const ANSI = /\x1b\[[0-9;:]*m/g;
const plain = (ls: readonly string[]) => ls.map((l) => l.replace(ANSI, "")).join("\n");

beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
	vi.stubEnv("NYCODE_ASCII_ICONS", "");
	initTheme("dark");
	notices.setNoticesActive(true);
});
afterEach(() => {
	notices.setNoticesActive(false);
	vi.unstubAllEnvs();
});

const assistantMessage = (extra: Partial<AssistantMessage>): AssistantMessage =>
	({ role: "assistant", content: [], stopReason: "error", timestamp: 0, ...extra }) as AssistantMessage;
const RATE_LIMIT = '429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}';
const ui = { requestRender() {} } as unknown as TUI;

test("erro do provedor: texto pt-BR com a causa; desligado, o `Error:` do upstream", () => {
	const m = assistantMessage({ errorMessage: RATE_LIMIT });
	const enabledText = plain(new AssistantMessageComponent(m).render(100));
	assert.match(enabledText, /O provedor está limitando o uso/);
	assert.ok(!enabledText.includes("Error:"));
	vi.stubEnv("NYCODE_AVISOS", "0");
	const disabledText = plain(new AssistantMessageComponent(m).render(100));
	assert.match(disabledText, /Error: 429/);
	assert.ok(!disabledText.includes("O provedor"));
});

test("interrupção: `interrompido por você`; desligado, `Operation aborted`", () => {
	const m = assistantMessage({ stopReason: "aborted" });
	assert.match(plain(new AssistantMessageComponent(m).render(100)), /interrompido por você/);
	vi.stubEnv("NYCODE_AVISOS", "0");
	assert.match(plain(new AssistantMessageComponent(m).render(100)), /Operation aborted/);
});

test("linha de nova tentativa: causa e tecla de cancelar; desligado, o `Retrying` do upstream", () => {
	const enabledText = new RetryStatusIndicator(ui, 1, 3, 5000, RATE_LIMIT);
	assert.match(plain(enabledText.render(120)), /limite de uso do provedor · nova tentativa em 5s · 1 de 3/);
	enabledText.dispose();
	vi.stubEnv("NYCODE_AVISOS", "0");
	const disabledText = new RetryStatusIndicator(ui, 1, 3, 5000, RATE_LIMIT);
	assert.match(plain(disabledText.render(120)), /Retrying \(1\/3\) in 5s/);
	disabledText.dispose();
});

test("compactação: barra `compactado` ligada; desligado, o rótulo `[compaction]`", () => {
	const msg = { role: "compactionSummary", summary: "resumo", tokensBefore: 252284, timestamp: Date.now() - 60_000 };
	const enabledText = plain(new CompactionSummaryMessageComponent(msg as never).render(100));
	assert.match(enabledText, /compactado/);
	assert.ok(!enabledText.includes("[compaction]"));
	vi.stubEnv("NYCODE_AVISOS", "0");
	const disabledText = plain(new CompactionSummaryMessageComponent(msg as never).render(100));
	assert.match(disabledText, /\[compaction\]/);
});

function noticeHost() {
	const chatContainer = new Container();
	return { chatContainer, editorContainer: new Container(), ui, outputPad: 1 };
}

test("neutralBox, compactedSession, reloaded e untrustedProject: ligados desenham; desligados cedem ao upstream", () => {
	const h = noticeHost();
	assert.equal(notices.neutralBox(h, "\u2063aviso informativo", "info"), true);
	assert.equal(notices.neutralBox(h, "texto comum", "info"), false);
	assert.equal(notices.compactedSession(h, 3), true);
	assert.equal(notices.reloaded(h, false), true);
	assert.ok(notices.untrustedProject(h));
	assert.ok(h.chatContainer.children.length >= 6);
	vi.stubEnv("NYCODE_AVISOS", "0");
	const f = noticeHost();
	assert.equal(notices.neutralBox(f, "\u2063aviso informativo", "info"), false);
	assert.equal(notices.compactedSession(f, 3), false);
	assert.equal(notices.reloaded(f, false), false);
	assert.equal(notices.untrustedProject(f), undefined);
	assert.equal(notices.reloading(f), undefined);
	assert.equal(f.chatContainer.children.length, 0);
});

test("sem a extensão carregada os ganchos cedem ao upstream", () => {
	notices.setNoticesActive(false);
	assert.equal(notices.withoutPrefix("x"), undefined);
	assert.equal(notices.hidesBugHint(), false);
});

test("prefixos e sugestão de bug: sem `Error:`/`Warning:` e sem a dica ligados; os do upstream desligados", () => {
	assert.equal(notices.withoutPrefix("falhou"), "falhou");
	assert.equal(notices.hidesBugHint(), true);
	assert.equal(notices.retryColor(), "warning");
	assert.deepEqual(notices.retryIndicatorOptions(), { frames: [""] });
	vi.stubEnv("NYCODE_AVISOS", "0");
	assert.equal(notices.withoutPrefix("falhou"), undefined);
	assert.equal(notices.hidesBugHint(), false);
	assert.equal(notices.retryColor(), "muted");
	assert.equal(notices.retryIndicatorOptions(), undefined);
});

test("retry: início e fim ligados tratam o evento; desligados não tocam na conversa", () => {
	const h = noticeHost();
	assert.equal(notices.retryStart({ attempt: 1, maxAttempts: 3, errorMessage: RATE_LIMIT }), true);
	assert.equal(notices.retryEnd(h, { attempt: 3, finalError: RATE_LIMIT }), true);
	assert.match(plain(h.chatContainer.render(100)), /Tentei 3 vezes/);
	vi.stubEnv("NYCODE_AVISOS", "0");
	const f = noticeHost();
	assert.equal(notices.retryStart({ attempt: 1, maxAttempts: 3 }), false);
	assert.equal(notices.retryEnd(f, { attempt: 3, finalError: "x" }), false);
	assert.equal(f.chatContainer.children.length, 0);
});

// U03-F25-005: without the fix the diagnostics detail of a retry without an error message ended in the text "undefined".
test("retryStart reports no literal undefined when the retry event carries no error message", () => {
	const events: Array<{ detalhe: string }> = [];
	const sink = Symbol.for("nycode:diag");
	writeGlobal(sink, (event: { detalhe: string }) => events.push(event));
	try {
		assert.equal(notices.retryStart({ attempt: 1, maxAttempts: 3 }), true);
	} finally {
		writeGlobal(sink, undefined);
	}
	assert.equal(events.length, 1);
	assert.ok(!events[0]?.detalhe.includes("undefined"));
});

test("largura respeita colunas visíveis de caracteres CJK/duplos e OSC 8 sem estourar a largura da tela", () => {
	const screenWidth = 40;
	const abortedMessage = assistantMessage({
		stopReason: "aborted",
		errorMessage: "日本語テストエラー",
	});
	for (const line of new AssistantMessageComponent(abortedMessage).render(screenWidth)) {
		assert.ok(visibleWidth(line) <= screenWidth, `abortedMessage estourou ${screenWidth}: ${visibleWidth(line)}`);
	}
	const h = noticeHost();
	assert.equal(notices.neutralBox(h, "\u2063日本語の通知", "info"), true);
	const boxLines = h.chatContainer.render(screenWidth);
	const boxContent = boxLines.filter((l) => l.replace(ANSI, "").trim().length > 0);
	assert.equal(boxContent.length, 1, "neutralBox com título CJK curto não deveria quebrar a hora para segunda linha");
	for (const line of boxLines) {
		assert.ok(visibleWidth(line) <= screenWidth, `neutralBox estourou ${screenWidth}: ${visibleWidth(line)}`);
	}
});
