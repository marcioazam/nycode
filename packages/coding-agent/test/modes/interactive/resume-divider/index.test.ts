// K20: the resumed-session divider replaces the plain "Resumed session" status line.
import assert from "node:assert/strict";
import { visibleWidth } from "@nycode/tui";
import { test } from "vitest";
import { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import {
	centeredLine,
	dividerParts,
	elapsedLabel,
	type ResumeHost,
	showResumeDivider,
} from "../../../../src/modes/interactive/resume-divider/index.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

const vw = (s: string) => [...s].length;
const MIN = 60_000;

test("elapsedLabel: pt-BR curto por faixa; inválido some", () => {
	assert.equal(elapsedLabel(10_000), "agora há pouco");
	assert.equal(elapsedLabel(5 * MIN), "há 5 min");
	assert.equal(elapsedLabel(125 * MIN), "há 2h");
	assert.equal(elapsedLabel(50 * 60 * MIN), "há 2d");
	assert.equal(elapsedLabel(Number.NaN), "");
	assert.equal(elapsedLabel(-1), "");
});

test("dividerParts: título, nome (se houver) e tempo de inatividade", () => {
	assert.deepEqual(dividerParts({ name: " abas ", lastAt: 0, now: 125 * MIN }), [
		"sessão retomada",
		"abas",
		"parada há 2h",
	]);
	assert.deepEqual(dividerParts({ name: undefined, lastAt: Number.NaN, now: 0 }), ["sessão retomada"]);
});

test("centeredLine: divisor sem régua, centralizado; detalhes caem do fim quando falta espaço", () => {
	const parts = ["sessão retomada", "abas", "parada há 2h"];
	for (const w of [0, 3, 10, 22, 30, 50, 120]) {
		const l = centeredLine(w, parts, vw);
		assert.ok(vw(l) <= w, `largura ${w}`);
		assert.equal(l.length - l.trimStart().length, Math.floor((w - vw(l.trim())) / 2));
	}
	assert.equal(centeredLine(80, parts, vw).trim(), "sessão retomada · abas · parada há 2h");
	assert.equal(centeredLine(30, parts, vw).trim(), "sessão retomada · abas");
	assert.equal(centeredLine(10, parts, vw), "sessão ret");
});

type Child = Parameters<ResumeHost["chatContainer"]["addChild"]>[0];

function host(name: string | undefined, leaf: string | undefined) {
	const kids: Child[] = [];
	let renders = 0;
	const im: ResumeHost = {
		sessionManager: { getSessionName: () => name, getLeafEntry: () => (leaf ? { timestamp: leaf } : undefined) },
		chatContainer: { addChild: (c) => kids.push(c) },
		ui: { requestRender: () => renders++ },
	};
	return { im, kids, renders: () => renders };
}

test("showResumeDivider: põe espaçador e divisor no chat e pede render", () => {
	initTheme("dark");
	const h = host("abas", new Date(Date.now() - 3 * MIN).toISOString());
	showResumeDivider(h.im);
	assert.equal(h.renders(), 1);
	assert.equal(h.kids.length, 2);
	const text = "sessão retomada · abas · parada há 3 min";
	const out = (h.kids.at(1)?.render(80).at(0) ?? "").replace(/\x1b\[[0-9;]*m/g, "");
	assert.equal(out, " ".repeat(Math.floor((80 - visibleWidth(text)) / 2)) + text);
});

test("K20: resuming a session shows the divider, not the plain status line", async () => {
	initTheme("dark");
	const h = host("x", undefined);
	const statuses: string[] = [];
	const self = {
		...h.im,
		clearStatusIndicator() {},
		runtimeHost: { switchSession: async () => ({ cancelled: false }) },
		createProjectTrustContext: () => undefined,
		showStatus: (m: string) => statuses.push(m),
	};
	// The method is a private member of InteractiveMode: reach it by name, without a cast.
	const handleResumeSession: unknown = Reflect.get(InteractiveMode.prototype, "handleResumeSession");
	if (typeof handleResumeSession !== "function") throw new Error("handleResumeSession is missing");
	const result: unknown = await Reflect.apply(handleResumeSession, self, ["/tmp/s.jsonl"]);
	assert.deepEqual(result, { cancelled: false });
	assert.deepEqual(statuses, []);
	assert.equal(h.kids.length, 2);
});
