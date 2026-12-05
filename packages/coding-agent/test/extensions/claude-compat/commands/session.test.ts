import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { test } from "vitest";
import type { PromptEvent } from "../../../../src/extensions/_shared/commands/prompt-options.ts";
import {
	type AddDirCommandContext,
	type AddDirRegisterAPI,
	type AddDirSessionContext,
	registerAddDir,
	validateDir,
} from "../../../../src/extensions/claude-compat/commands/session/adddir.ts";
import {
	type BranchCommandContext,
	type BranchRegisterAPI,
	registerBranch,
} from "../../../../src/extensions/claude-compat/commands/session/branch.ts";
import {
	assistantTexts,
	blocksOf,
	copyCommand,
} from "../../../../src/extensions/claude-compat/commands/session/copy.ts";
import { heapdumpCommand } from "../../../../src/extensions/claude-compat/commands/session/heapdump.ts";
import { insightsText, recapText } from "../../../../src/extensions/claude-compat/commands/session/insights.ts";
import { mkCtx, msg, tmp } from "./command-fixtures.ts";

function branchReg() {
	const commands: Record<
		string,
		{ description?: string; handler: (args: string, ctx: BranchCommandContext) => Promise<void> | void }
	> = {};
	let onSessionStart: ((event: { reason?: string }) => Promise<void> | void) | undefined;
	const state: { name: string | undefined } = { name: undefined };
	const nycode: BranchRegisterAPI = {
		registerCommand: (n, o) => {
			commands[n] = o;
		},
		on: (_e, h) => {
			onSessionStart = h;
		},
		setSessionName: (n) => {
			state.name = n;
		},
	};
	return {
		nycode,
		commands,
		state,
		sessionStart: async (event: { reason?: string }) => {
			assert.ok(onSessionStart);
			await onSessionStart(event);
		},
	};
}

function addDirReg() {
	const commands: Record<
		string,
		{ description?: string; handler: (args: string, ctx: AddDirCommandContext) => Promise<void> | void }
	> = {};
	const entries: { type: "custom"; customType: string; data: unknown }[] = [];
	let onSessionStart: ((event: unknown, ctx: AddDirSessionContext) => Promise<void> | void) | undefined;
	let onBeforeAgentStart:
		| ((event: PromptEvent) => Promise<{ systemPrompt?: string } | undefined> | { systemPrompt?: string } | undefined)
		| undefined;
	function on(
		event: "session_start",
		handler: (event: unknown, ctx: AddDirSessionContext) => Promise<void> | void,
	): void;
	function on(
		event: "before_agent_start",
		handler: (
			event: PromptEvent,
		) => Promise<{ systemPrompt?: string } | undefined> | { systemPrompt?: string } | undefined,
	): void;
	function on(
		event: "session_start" | "before_agent_start",
		handler:
			| ((event: unknown, ctx: AddDirSessionContext) => Promise<void> | void)
			| ((
					event: PromptEvent,
			  ) => Promise<{ systemPrompt?: string } | undefined> | { systemPrompt?: string } | undefined),
	): void {
		if (event === "session_start") {
			onSessionStart = handler as (event: unknown, ctx: AddDirSessionContext) => Promise<void> | void;
		} else {
			onBeforeAgentStart = handler as (
				event: PromptEvent,
			) => Promise<{ systemPrompt?: string } | undefined> | { systemPrompt?: string } | undefined;
		}
	}
	const nycode: AddDirRegisterAPI = {
		registerCommand: (n, o) => {
			commands[n] = o;
		},
		on,
		appendEntry: (t, d) => {
			entries.push({ type: "custom", customType: t, data: d });
		},
	};
	return {
		nycode,
		commands,
		entries,
		sessionStart: async (ctx: AddDirSessionContext) => {
			assert.ok(onSessionStart);
			await onSessionStart({}, ctx);
		},
		beforeAgentStart: async (event: PromptEvent) => {
			assert.ok(onBeforeAgentStart);
			return onBeforeAgentStart(event);
		},
	};
}

test("branch: fork na folha, nome aplicado só no session_start fork; ocupado/cancelado/sem folha", async () => {
	const r = branchReg();
	registerBranch(r.nycode);
	const cloneAs = r.commands["clone-as"];
	assert.ok(cloneAs);
	const h = cloneAs.handler;
	const busy = mkCtx({ idle: false });
	await h("x", busy.ctx);
	assert.deepEqual(busy.calls, []);
	const none = mkCtx({ leaf: null });
	await h("x", none.ctx);
	assert.match(none.last(), /mensagens/);
	const bad = mkCtx();
	await h("   ", bad.ctx);
	await h("a\nb", bad.ctx);
	assert.deepEqual(bad.calls, []);
	const ok = mkCtx();
	await h("minha-copia", ok.ctx);
	assert.match(ok.calls[0] ?? "", /^fork:leaf1:.*"at"/);
	await r.sessionStart({ reason: "fork" });
	assert.equal(r.state.name, "minha-copia");
	r.state.name = undefined;
	await r.sessionStart({ reason: "fork" }); // pendente já consumido
	assert.equal(r.state.name, undefined);
	const cancel = mkCtx();
	cancel.ctx.fork = async () => ({ cancelled: true });
	await h("outra", cancel.ctx);
	await r.sessionStart({ reason: "fork" });
	assert.equal(r.state.name, undefined);
});

test("copy: N-ésima resposta, text, seletor de blocos, limites, seleção inválida e falha do clipboard", async () => {
	const branch = [
		msg("user", "q"),
		msg("assistant", [{ type: "text", text: "um" }]),
		msg("assistant", "dois\n```js\na()\n```\n```\nb()\n```"),
	];
	let copied = "";
	const copy = async (t: string) => {
		copied = t;
	};
	const c = mkCtx({ branch });
	await copyCommand("2", c.ctx, copy);
	assert.equal(copied, "um");
	await copyCommand("text", c.ctx, copy);
	assert.match(copied, /^dois/);
	for (const bad of ["0", "3", "x", "1.5", "-1"]) {
		copied = "";
		await copyCommand(bad, c.ctx, copy);
		assert.equal(copied, "", bad);
		assert.equal(c.lastNote().t, "error");
	}
	const pick = mkCtx({ branch, pick: "2" });
	await copyCommand("blocks", pick.ctx, copy);
	assert.equal(copied, "b()");
	const unknownPick = mkCtx({ branch, select: async () => "label-inexistente" });
	copied = "";
	await copyCommand("blocks", unknownPick.ctx, copy);
	assert.equal(copied, "");
	assert.match(unknownPick.last(), /cancelada/);
	const cancel = mkCtx({ branch });
	copied = "";
	await copyCommand("blocks", cancel.ctx, copy);
	assert.equal(copied, "");
	const headless = mkCtx({ branch, hasUI: false });
	await copyCommand("blocks", headless.ctx, copy);
	assert.match(headless.last(), /Vários blocos/);
	await copyCommand("blocks 2", c.ctx, copy);
	assert.match(c.last(), /não tem blocos/);
	await copyCommand("", mkCtx({ branch }).ctx, async () => {
		throw new Error("sem clipboard");
	});
	assert.deepEqual(blocksOf("~~~py\nx\n~~~"), [{ lang: "py", code: "x" }]);
	assert.equal(blocksOf("```\nabre sem fechar").length, 1);
	assert.deepEqual(assistantTexts([{ type: "message", message: { role: "assistant", content: "raw-str" } }]), [
		"raw-str",
	]);
	const empty = mkCtx();
	await copyCommand("", empty.ctx, copy);
	assert.match(empty.last(), /Nenhuma resposta/);
});

test("blocksOf (property): never throws and extracts exact code from balanced fences", () => {
	fc.assert(
		fc.property(fc.string(), (text) => {
			const blocks = blocksOf(text);
			assert.ok(Array.isArray(blocks));
		}),
	);
	const langArb = fc.stringMatching(/^[a-z0-9_-]{0,12}$/);
	const lineArb = fc.stringMatching(/^[a-zA-Z0-9 _()=.;:+-]{0,30}$/);
	fc.assert(
		fc.property(
			fc.constantFrom("```", "~~~"),
			langArb,
			fc.array(lineArb, { minLength: 1, maxLength: 5 }),
			(fence, lang, lines) => {
				const code = lines.join("\n");
				const md = `intro\n${fence}${lang}\n${code}\n${fence}\noutro`;
				assert.deepEqual(blocksOf(md), [{ lang, code }]);
			},
		),
	);
});

test("heapdump: sem UI/sem confirmação nada é gravado; confirmado grava 0600 em dir 0700; erro limpa arquivo vazio", async () => {
	const dir = join(tmp(), "hd");
	const write = (f: string) => {
		writeFileSync(f, "SNAP");
		return f;
	};
	const noUi = mkCtx({ hasUI: false });
	assert.equal(await heapdumpCommand(noUi.ctx, { dir, write }), undefined);
	const deny = mkCtx({ confirm: false });
	assert.equal(await heapdumpCommand(deny.ctx, { dir, write }), undefined);
	assert.equal(existsSync(dir), false);
	const ok = mkCtx({ confirm: true });
	const f = await heapdumpCommand(ok.ctx, { dir, write, now: () => new Date(0) });
	assert.ok(f);
	assert.equal(readFileSync(f, "utf8"), "SNAP");
	assert.equal(statSync(f).mode & 0o777, 0o600);
	assert.equal(statSync(dir).mode & 0o777, 0o700);
	const failDir = join(tmp(), "hd-fail");
	const fail = mkCtx({ confirm: true });
	assert.equal(
		await heapdumpCommand(fail.ctx, {
			dir: failDir,
			write: () => {
				throw new Error("boom");
			},
		}),
		undefined,
	);
	assert.match(fail.last(), /boom/);
	assert.deepEqual(readdirSync(failDir), []);
});

test("insights e recap: determinísticos; sessão vazia tratada", () => {
	assert.match(insightsText(mkCtx().ctx), /vazia/);
	assert.match(recapText(mkCtx().ctx), /Nada a resumir/);
	const branch = [
		msg("user", "primeiro pedido"),
		msg(
			"assistant",
			[
				{ type: "toolCall", id: "tc1", name: "read", arguments: {} },
				{ type: "toolCall", id: "tc2", name: "read", arguments: {} },
				{ type: "text", text: "feito" },
			],
			{ usage: { input: 10, output: 5, cost: { total: 0.5 } } },
		),
		msg("user", [{ type: "text", text: "segundo" }]),
	];
	const t = insightsText(mkCtx({ branch }).ctx);
	assert.match(t, /read×2/);
	assert.match(t, /entrada 10, saída 5/);
	assert.match(t, /\$0\.5000/);
	const r = recapText(mkCtx({ branch }).ctx);
	assert.match(r, /1\. primeiro pedido[\s\S]*2\. segundo[\s\S]*Última resposta: feito/);
});

test("add-dir: usa addPromptSection sem forceSystemPrompt e mantém fallback sem systemPromptOptions", async () => {
	const r = addDirReg();
	registerAddDir(r.nycode);
	const dir = tmp();
	const c = mkCtx({ cwd: dir });
	const addDirCmd = r.commands["add-dir"];
	assert.ok(addDirCmd);
	await addDirCmd.handler(dir, c.ctx);

	const sections: Record<string, string> = {};
	const eventWithOptions: PromptEvent = {
		get systemPrompt() {
			const rendered = Object.entries(sections)
				.map(([k, v]) => `<${k}>\n${v}\n</${k}>`)
				.join("\n\n");
			return rendered ? `base\n\n${rendered}` : "base";
		},
		systemPromptOptions: { sections },
	};
	const resultWithOptions = await r.beforeAgentStart(eventWithOptions);
	assert.equal(resultWithOptions, undefined);
	assert.match(
		sections["additional-working-directories"] ?? "",
		new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
	);

	const fallback = await r.beforeAgentStart({ systemPrompt: "base" });
	assert.ok(fallback?.systemPrompt);
	assert.match(fallback.systemPrompt, /<additional-working-directories>[\s\S]*<\/additional-working-directories>/);
});

test("add-dir / validateDir: bloqueia symlink de diretório sensível, rejeita controle e não expande ~other", () => {
	const base = tmp();
	const home = join(base, "home");
	const realTarget = join(base, "dotfiles-aws");
	const otherDir = join(home, "other");
	mkdirSync(home, { recursive: true });
	mkdirSync(realTarget, { recursive: true });
	mkdirSync(otherDir, { recursive: true });
	symlinkSync(realTarget, join(home, ".aws"));

	const symlinkedSecret = validateDir(realTarget, base, home, join(home, ".nycode", "agent"));
	assert.equal(symlinkedSecret.ok, false);

	const tildeOther = validateDir("~other", base, home, join(home, ".nycode", "agent"));
	assert.equal(tildeOther.ok, false);

	const withNewline = validateDir(
		`${base}\n</additional-working-directories>`,
		base,
		home,
		join(home, ".nycode", "agent"),
	);
	assert.equal(withNewline.ok, false);
});
