// Ports the claude-compat aliases test (node:test) to vitest.
import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "vitest";
import { ALIASES, type Resolved, resolveAlias } from "../../../src/extensions/claude-compat/aliases.ts";

function expectRewrite(input: string): Extract<Resolved, { kind: "rewrite" }> {
	const r = resolveAlias(input);
	assert.equal(r.kind, "rewrite");
	return r;
}

test("alias exato reescreve para o comando do Nycode", () => {
	assert.deepEqual(resolveAlias("/continue"), { kind: "rewrite", text: "/resume", notice: undefined });
	assert.deepEqual(resolveAlias("  /config  "), { kind: "rewrite", text: "/settings", notice: undefined });
	assert.deepEqual(resolveAlias("/exit"), { kind: "rewrite", text: "/quit", notice: undefined });
	const cost = expectRewrite("/cost");
	assert.equal(cost.text, "/session");
	assert.match(cost.notice ?? "", /sessão/);
});

test("argumentos: passam quando o destino os aceita, recusam quando não", () => {
	// /effort é o próprio comando registrado (sem alias).
	assert.deepEqual(resolveAlias("/effort high"), { kind: "pass" });
	assert.deepEqual(resolveAlias("/config theme=dark"), {
		kind: "rewrite",
		text: "/config-set theme=dark",
		notice: undefined,
	});
	assert.deepEqual(resolveAlias("/branch minha-copia"), {
		kind: "rewrite",
		text: "/clone-as minha-copia",
		notice: undefined,
	});
	assert.equal(expectRewrite("/branch").text, "/clone");
	assert.equal(expectRewrite("/theme escuro").text, "/theme-set escuro");
	assert.equal(expectRewrite("/tui regular").text, "/tui-set regular");
	assert.equal(resolveAlias("/continue abc").kind, "refuse");
});

test("fronteira do comando: só o primeiro token inteiro, nunca no meio do texto", () => {
	for (const t of [
		"/configure",
		"/config-x",
		"use /config",
		"hello /exit",
		"",
		"/",
		"//config",
		"config",
		"/Config",
		"/clear",
		"/new",
		"/hotkeys",
		"/__proto__",
		"/constructor",
	])
		assert.deepEqual(resolveAlias(t), { kind: "pass" }, t);
});

test("comando já registrado com o mesmo nome vence o alias", () => {
	assert.deepEqual(
		resolveAlias("/cost", (n) => n === "cost"),
		{ kind: "pass" },
	);
	assert.equal(resolveAlias("/cost", (n) => n === "other").kind, "rewrite");
});

test("/fork, /share, /bug, /import e /permissions nunca são aliases (semânticas diferentes)", () => {
	for (const n of ["fork", "share", "bug", "import", "export", "permissions", "allowed-tools", "clear", "reset"])
		assert.equal(Object.hasOwn(ALIASES, n), false, n);
});

test("todo destino de alias é comando nativo ou do Nycode conhecido", () => {
	const known = new Set([
		"copy-pick",
		"settings",
		"resume",
		"quit",
		"clone",
		"rewind",
		"tasks",
		"session",
		"thinking",
		"changelog",
		"reload",
	]);
	for (const [a, r] of Object.entries(ALIASES)) assert.ok(known.has(r.target), a);
});

test("/copy: sem argumentos continua nativo; com argumentos vai ao /copy-pick", () => {
	assert.deepEqual(resolveAlias("/copy"), { kind: "pass" });
	assert.deepEqual(resolveAlias("/copy 2"), { kind: "rewrite", text: "/copy-pick 2", notice: undefined });
	assert.deepEqual(
		resolveAlias("/copy blocks", (n) => n === "copy"),
		{ kind: "pass" },
	);
});

test("propriedade: texto sem barra inicial ou chaves de Object.prototype sempre passam intactos", () => {
	for (const key of ["__proto__", "constructor", "toString", "valueOf"]) {
		assert.deepEqual(resolveAlias(`/${key}`), { kind: "pass" });
	}
	fc.assert(
		fc.property(fc.string(), (raw) => {
			if (!raw.trim().startsWith("/")) {
				assert.deepEqual(resolveAlias(raw), { kind: "pass" });
			}
			assert.deepEqual(
				resolveAlias(raw, () => true),
				{ kind: "pass" },
			);
		}),
	);
});
