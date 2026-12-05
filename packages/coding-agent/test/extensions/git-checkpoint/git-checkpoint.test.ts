// Ported from rewind-tree.test.ts (Nycode patch tests). The "patch applies to the original and reverts" case has no
// counterpart (there is no patch any more); every other case and expectation is unchanged.
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import * as ckpt from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import gitCheckpointExtension from "../../../src/extensions/git-checkpoint/index.ts";
import { AGENT, choice, git, real, tmp } from "./rewind/real-session.ts";

const YES = "Sim, restaurar os arquivos";
const NO = "Não, manter os arquivos como estão";
const ASK = "Restaurar os arquivos para este ponto? As mudanças feitas depois dele se perdem.";
const MODE_TITLE = "Voltar para “p” · o que desfazer:";

const CP = { entryId: "u1", ref: "refs/nycode/checkpoints/1", prompt: "p", createdAt: "2026-01-01T00:00:00Z" };

interface StubUI {
	select: (title: string, options: string[]) => Promise<string | undefined>;
	notify: (m: string) => void;
	setEditorText: (t: string) => void;
}

interface StubContext {
	cwd: string;
	hasUI: boolean;
	ui: StubUI;
	navigateTree?: (id: string, opts?: { summarize?: boolean }) => Promise<{ cancelled: boolean; editorText?: string }>;
	sessionManager: {
		getSessionFile: () => string;
		getEntries: () => Array<{ type: string; customType: string; data: object }>;
		getBranch: () => object[];
		getLeafId: () => string | null;
	};
}

type StubHandler = (event: unknown, ctx: StubContext) => unknown;

interface StubCommand {
	handler: (args: string, ctx: StubContext) => Promise<void> | void;
}

class StubCommandMap extends Map<string, StubCommand> {
	override get(name: string): StubCommand {
		const cmd = super.get(name);
		if (!cmd) throw new Error(`command not registered: ${name}`);
		return cmd;
	}
}

/** Loads the extension, runs session_start with the given stored checkpoints. */
async function setup(opts: { checkout?: number; stored?: object[] } = {}) {
	const handlers = new Map<string, StubHandler>();
	const commands = new StubCommandMap();
	const calls: string[][] = [];
	const nycode = {
		on: (n: string, h: StubHandler) => handlers.set(n, h),
		registerCommand: (n: string, c: StubCommand) => commands.set(n, c),
		appendEntry: () => {},
		exec: async (_c: string, args: string[]) => {
			calls.push(args);
			if (args.includes("checkout"))
				return { code: opts.checkout ?? 0, stdout: "", stderr: "boom", killed: false, truncated: false };
			if (args.includes("ls-tree"))
				return { code: 0, stdout: "f.txt\n", stderr: "", killed: false, truncated: false };
			return { code: 0, stdout: "", stderr: "", killed: false, truncated: false };
		},
	};
	gitCheckpointExtension(nycode as unknown as ExtensionAPI);
	const notes: string[] = [];
	const answers: (string | undefined)[] = [];
	const selects: string[] = [];
	const ui: StubUI = {
		select: async (title: string, options: string[]) => {
			selects.push(title);
			if (title === "Voltar para:") return options[0];
			return answers.shift();
		},
		notify: (m: string) => notes.push(m),
		setEditorText: () => {},
	};
	const entries = (opts.stored ?? [CP]).map((data) => ({ type: "custom", customType: "git-checkpoint", data }));
	const ctx: StubContext = {
		cwd: tmp,
		hasUI: true,
		ui,
		sessionManager: {
			getSessionFile: () => join(tmp, "s.jsonl"),
			getEntries: () => entries,
			getBranch: () => [],
			getLeafId: () => null,
		},
	};
	const startHandler = handlers.get("session_start");
	if (!startHandler) throw new Error("session_start not registered");
	await startHandler({ reason: "startup" }, ctx);
	notes.length = 0; // drop session_start's own warnings (the stub exec has no real repo)
	const checkouts = () => calls.filter((a) => a.includes("checkout") && a.includes(CP.ref)).length;
	return { handlers, commands, ctx, notes, answers, selects, checkouts };
}
const before = (h: Map<string, StubHandler>, ctx: StubContext, targetId: string) => {
	const fn = h.get("session_before_tree");
	if (!fn) throw new Error("session_before_tree not registered");
	return fn({ preparation: { targetId } }, ctx);
};

test("registra o handler session_before_tree", async () => {
	assert.ok((await setup()).handlers.has("session_before_tree"));
});

test("/tree para a mensagem com checkpoint: sim restaura o código", async () => {
	const s = await setup();
	s.answers.push(YES);
	assert.equal(await before(s.handlers, s.ctx, "u1"), undefined);
	assert.deepEqual(s.selects, [ASK]);
	assert.equal(s.checkouts(), 1);
	assert.deepEqual(s.notes, ["Código restaurado para este ponto"]);
});

test("/tree: não mantém o código e não cancela a navegação", async () => {
	const s = await setup();
	s.answers.push(NO);
	assert.equal(await before(s.handlers, s.ctx, "u1"), undefined);
	assert.equal(s.checkouts(), 0);
});

test("/tree: diálogo cancelado mantém o código", async () => {
	const s = await setup();
	s.answers.push(undefined);
	assert.equal(await before(s.handlers, s.ctx, "u1"), undefined);
	assert.equal(s.checkouts(), 0);
});

test("/tree: alvo sem checkpoint (resposta do assistente) não pergunta", async () => {
	const s = await setup();
	await before(s.handlers, s.ctx, "assistant-7");
	assert.deepEqual(s.selects, []);
});

test("/tree: checkpoint sem ref de código não pergunta", async () => {
	const s = await setup({ stored: [{ ...CP, ref: "" }] });
	await before(s.handlers, s.ctx, "u1");
	assert.deepEqual(s.selects, []);
});

test("/tree sem UI não pergunta", async () => {
	const s = await setup();
	await before(s.handlers, { ...s.ctx, hasUI: false }, "u1");
	assert.deepEqual(s.selects, []);
});

test("/tree: falha do git avisa e não bloqueia", async () => {
	const s = await setup({ checkout: 1 });
	s.answers.push(YES);
	assert.equal(await before(s.handlers, s.ctx, "u1"), undefined);
	assert.ok(s.notes.some((n) => n.startsWith("Não foi possível restaurar o código")));
});

test("/tree: exceção na restauração vira aviso", async () => {
	const s = await setup();
	s.answers.push(YES);
	s.ctx.ui.notify = (m: string) => {
		if (m === "Código restaurado para este ponto") throw new Error("ui down");
		s.notes.push(m);
	};
	assert.equal(await before(s.handlers, s.ctx, "u1"), undefined);
	assert.deepEqual(s.notes, ["Não foi possível restaurar o código: ui down"]);
});

/** /rewind drives navigateTree, which in Nycode fires session_before_tree: simulate it. */
async function rewind(mode: string, navigated: { opts?: { summarize?: boolean } }) {
	const s = await setup();
	s.answers.push(mode);
	s.ctx.navigateTree = async (id: string, opts?: { summarize?: boolean }) => {
		if (opts !== undefined) navigated.opts = opts;
		await before(s.handlers, s.ctx, id);
		return { cancelled: false, editorText: "texto" };
	};
	await s.commands.get("rewind").handler("", s.ctx);
	return s;
}

test('guarda: /rewind "Code and conversation" não pergunta de novo na navegação', async () => {
	const nav: { opts?: { summarize?: boolean } } = {};
	const s = await rewind(choice("code-and-conversation"), nav);
	assert.deepEqual(s.selects, ["Voltar para:", MODE_TITLE]);
	assert.equal(s.checkouts(), 1);
	assert.equal(nav.opts?.summarize, false);
});

test("Summarize from here: navega com summarize e não toca o código", async () => {
	const nav: { opts?: { summarize?: boolean } } = {};
	const s = await rewind(choice("summary"), nav);
	assert.deepEqual(nav.opts, { summarize: true });
	assert.equal(s.checkouts(), 0);
	assert.deepEqual(s.selects, ["Voltar para:", MODE_TITLE]);
	assert.ok(s.notes.includes("✓ Voltou para “p” · resumido · o prompt está no campo"));
});

test("a guarda é liberada depois do /rewind (cancelado ou não)", async () => {
	const s = await setup();
	s.answers.push(choice("conversation"));
	s.ctx.navigateTree = async () => ({ cancelled: true });
	await s.commands.get("rewind").handler("", s.ctx);
	s.answers.push(YES);
	await before(s.handlers, s.ctx, "u1");
	assert.equal(s.checkouts(), 1);
});

// ---- end-to-end shadow repo with real git ----

test("pruneCheckpointRepos: remove repos antigos, mantém recentes, o vivo e arquivos; raiz ausente é ignorada", () => {
	const root = mkdtempSync(join(tmpdir(), "prune-"));
	const old = new Date(Date.now() - 40 * 86400e3);
	for (const d of ["old", "live", "fresh"]) mkdirSync(join(root, d));
	writeFileSync(join(root, "stray.txt"), "x");
	for (const d of ["old", "live", "stray.txt"]) utimesSync(join(root, d), old, old);
	ckpt.pruneCheckpointRepos(root, 30, join(root, "live"));
	assert.deepEqual(readdirSync(root).sort(), ["fresh", "live", "stray.txt"]);
	assert.doesNotThrow(() => ckpt.pruneCheckpointRepos(join(root, "missing"), 30));
});

test("checkpointRetentionDays: padrão de 30 dias sem configuração do usuário", () => {
	assert.equal(ckpt.checkpointRetentionDays(), ckpt.CHECKPOINT_RETENTION_DAYS);
});

test("sessionSlug e capCheckpoints: slug sem caracteres perigosos e teto de 100 mais recentes", () => {
	assert.equal(ckpt.sessionSlug("/a/b/ses são:1.jsonl"), "ses_s_o_1.jsonl");
	assert.equal(ckpt.sessionSlug(undefined), `ephemeral-${process.pid}`);
	const all = Array.from({ length: 105 }, (_, i) => i);
	const kept = ckpt.capCheckpoints(all);
	assert.equal(kept.length, ckpt.MAX_CHECKPOINTS_PER_SESSION);
	assert.deepEqual([kept[0], kept.at(-1)], [5, 104]);
	assert.equal(ckpt.capCheckpoints([1, 2]).length, 2);
});

test('fluxo real: baseline do primeiro edit, snapshot por prompt e /rewind "Code only" restaura o conteúdo', async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	writeFileSync(join(s.work, "b.txt"), "b-orig");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	assert.equal(s.appended.length, 1);
	const firstCp = s.appended[0];
	if (!firstCp) throw new Error("expected first checkpoint");
	assert.deepEqual(Object.keys(firstCp.data).sort(), ["createdAt", "entryId", "prompt", "ref"]);
	assert.match(firstCp.data.ref, /^refs\/nycode\/checkpoints\//);
	await s.run("u2", async () => {
		await s.edit("b.txt", "b-new");
		await s.edit("a.txt", "a3");
		await s.edit("c.txt", "created later");
	});
	assert.equal(s.appended.length, 2);
	assert.equal(s.read("a.txt"), "a3");

	await s.doRewind(1, choice("code")); // oldest: u1
	assert.equal(s.read("a.txt"), "a1"); // before the first edit
	assert.equal(s.read("b.txt"), "b-orig"); // first edit after the checkpoint: baseline restored
	assert.equal(s.read("c.txt"), "created later"); // file created later stays
	assert.deepEqual(s.notes.at(-1), ["✓ Voltou para “prompt u1” · só o código", "info"]);
	assert.equal(s.edits.length, 0); // Code only leaves the conversation untouched
});

test("/rewind lista do mais novo ao mais antigo com prompt truncado e escolha cancelada não faz nada", async () => {
	const s = await real();
	await s.run("u1", undefined, "first   prompt");
	await s.run("u2", undefined, "x".repeat(100));
	s.answers.push(undefined);
	await s.commands.get("rewind").handler("", s.ctx);
	const lastSelect = s.selects.at(-1);
	if (!lastSelect) throw new Error("expected select call");
	const [opt0, opt1] = lastSelect.options;
	assert.equal(lastSelect.options.length, 2);
	assert.ok(opt0?.startsWith("1. ") && opt0.endsWith(`${"x".repeat(60)}…`));
	assert.ok(opt1?.startsWith("2. ") && opt1.endsWith("first prompt"));
	assert.equal(s.selects.length, 1);
	const n = s.notes.length;
	await s.doRewind(0, undefined); // mode cancelled
	assert.equal(s.notes.length, n);
});

test("/rewind sem checkpoints avisa; sem UI não faz nada; label marca checkpoint sem snapshot", async () => {
	const s = await real();
	await s.commands.get("rewind").handler("", s.ctx);
	assert.deepEqual(s.notes.at(-1), ["Nenhum checkpoint registrado ainda", "info"]);
	const n = s.notes.length;
	await s.commands.get("rewind").handler("", { ...s.ctx, hasUI: false });
	assert.equal(s.notes.length, n);
	const r = await real({
		stored: [
			{ entryId: "e1", ref: "", prompt: "", createdAt: "2026-01-01T00:00:00Z" },
			{ entryId: "", ref: "x" },
		],
	});
	r.answers.push(undefined);
	await r.commands.get("rewind").handler("", r.ctx);
	const firstSelect = r.selects[0];
	if (!firstSelect) throw new Error("expected select call");
	assert.equal(firstSelect.options.length, 1); // entry without entryId discarded
	assert.ok(firstSelect.options[0]?.endsWith("(prompt vazio) [sem snapshot de código]"));
});

test("restauração: checkpoint sem ref e snapshot vazio deixam o código intacto", async () => {
	const s = await real({ stored: [{ entryId: "e1", ref: "", prompt: "p", createdAt: "2026-01-01T00:00:00Z" }] });
	await s.doRewind(0, choice("code"));
	assert.deepEqual(s.notes.at(-2), ["Este ponto não tem snapshot de código · o código não foi alterado", "warning"]);
	assert.deepEqual(s.notes.at(-1), ["✓ Voltou para “p” · só o código", "info"]);

	const e = await real();
	writeFileSync(join(e.work, "keep.txt"), "keep");
	await e.run("u1"); // no edited files: empty tree
	await e.doRewind(0, choice("code"));
	assert.ok(e.notes.some(([m]) => m === "Este ponto não tem arquivos · o código não foi alterado"));
	assert.equal(e.read("keep.txt"), "keep");
});

test("restauração: ref inexistente falha com aviso e não conclui o rewind nem navega", async () => {
	const s = await real({
		stored: [{ entryId: "e1", ref: "refs/nycode/checkpoints/nope", prompt: "p", createdAt: "2026-01-01T00:00:00Z" }],
	});
	let navigated = 0;
	await s.doRewind(0, choice("code-and-conversation"), async () => {
		navigated++;
		return { cancelled: false };
	});
	assert.ok(s.notes.some(([m, l]) => m.startsWith("Não foi possível restaurar o código:") && l === "warning"));
	assert.ok(!s.notes.some(([m]) => m.startsWith("✓ Voltou")));
	assert.equal(navigated, 0);
});

test('modos de conversa: "Conversation only" não toca o código; editorText, cancelamento e exceção', async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	let opts: [string, unknown] | undefined;
	await s.doRewind(0, choice("conversation"), async (id, o) => {
		opts = [id, o];
		return { cancelled: false, editorText: "refill" };
	});
	assert.deepEqual(opts, ["u1", { summarize: false }]);
	assert.deepEqual(s.edits, ["refill"]);
	assert.equal(s.read("a.txt"), "a2");
	assert.deepEqual(s.notes.at(-1), ["✓ Voltou para “prompt u1” · só a conversa · o prompt está no campo", "info"]);

	const before = s.notes.length;
	await s.doRewind(0, choice("conversation"), async () => ({ cancelled: true }));
	assert.equal(s.notes.length, before); // cancelled: no "✓ Voltou"
	await s.doRewind(0, choice("conversation"), async () => {
		throw new Error("nav down");
	});
	assert.deepEqual(s.notes.at(-1), ["Não foi possível restaurar a conversa: nav down", "error"]);

	await s.doRewind(0, choice("code-and-conversation"));
	assert.equal(s.read("a.txt"), "a1");
	assert.deepEqual(s.notes.at(-1), ["✓ Voltou para “prompt u1” · código e conversa", "info"]);
});

test("arquivo ignorado (.git/info/exclude) não entra no checkpoint nem é restaurado; edição fora da árvore é ignorada", async () => {
	const s = await real();
	writeFileSync(join(s.work, ".git", "info", "exclude"), "secret.txt\n");
	await s.fire("session_start", { reason: "resume" }); // mirrors exclude into the shadow
	writeFileSync(join(s.work, "secret.txt"), "s1");
	writeFileSync(join(s.work, "a.txt"), "a1");
	const outside = join(tmp, `outside-${s.work.split("-").at(-1)}.txt`);
	await s.run("u1", async () => {
		await s.edit("secret.txt", "s2");
		await s.edit("a.txt", "a2");
		await s.fire("tool_call", { toolName: "write", input: { path: outside } });
		await s.fire("tool_call", { toolName: "read", input: { path: join(s.work, "ignored-read.txt") } }); // read is not tracked
		await s.fire("tool_call", { toolName: "edit", input: {} }); // no target
	});
	await s.run("u2", async () => {
		await s.edit("a.txt", "a3");
	});
	await s.doRewind(1, choice("code"));
	assert.equal(s.read("a.txt"), "a1");
	assert.equal(s.read("secret.txt"), "s2");
	assert.ok(!existsSync(outside));
});

test("arquivo apagado depois do checkpoint volta no rewind; diretório via symlink é rastreado onde realmente está", async () => {
	const s = await real();
	mkdirSync(join(s.work, "real"));
	symlinkSync(join(s.work, "real"), join(s.work, "link"));
	writeFileSync(join(s.work, "real", "f.txt"), "f1");
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
		await s.edit("link/f.txt", "f2");
	});
	await s.run("u2");
	rmSync(join(s.work, "a.txt"));
	writeFileSync(join(s.work, "real", "f.txt"), "f3");
	await s.run("u3"); // tracked a.txt deleted: deletion is recorded
	await s.doRewind(2, choice("code"));
	assert.equal(s.read("a.txt"), "a1");
	assert.equal(s.read("real/f.txt"), "f1");
});

test("rewind a um checkpoint intermediário restaura a versão daquele ponto", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	await s.run("u2", async () => {
		await s.edit("a.txt", "a3");
	});
	await s.run("u3", async () => {
		await s.edit("a.txt", "a4");
	});
	await s.doRewind(1, choice("code")); // u2: state before run 2's edit
	assert.equal(s.read("a.txt"), "a2");
});

test("execução continuada (agent_start sem prompt) reaproveita o checkpoint; follow-up pendente cria outro", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	const execsBefore = s.execs.length;
	await s.fire("agent_start");
	await s.fire("turn_start"); // retry: without before_agent_start
	await s.fire("turn_end");
	assert.equal(s.appended.length, 1);
	assert.ok(!s.execs.slice(execsBefore).some((a) => a.includes("commit")));
	// queued follow-up: new snapshot, but turn_end finds the already-recorded message
	s.ctx.hasPendingMessages = () => true;
	await s.fire("agent_start");
	await s.fire("turn_start");
	await s.fire("turn_end");
	assert.equal(s.appended.length, 1);
	// prompt repeating an already-recorded message: drops the new snapshot
	s.ctx.hasPendingMessages = () => false;
	await s.fire("agent_start");
	await s.fire("before_agent_start");
	await s.fire("turn_start");
	await s.fire("turn_end");
	assert.equal(s.appended.length, 1);
	// no user message in the branch: nothing is recorded
	const e = await real();
	await e.fire("agent_start");
	await e.fire("before_agent_start");
	await e.fire("turn_start");
	await e.fire("turn_end");
	assert.equal(e.appended.length, 0);
});

test("CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING=1 não registra checkpoints", async () => {
	const s = await real();
	process.env.CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING = "1";
	try {
		await s.run("u1");
	} finally {
		delete process.env.CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING;
	}
	assert.equal(s.appended.length, 0);
	await s.commands.get("rewind").handler("", s.ctx);
	assert.deepEqual(s.notes.at(-1), ["Nenhum checkpoint registrado ainda", "info"]);
});

test("retenção: lista de rewind limitada a 100 ao retomar e ao gravar o 101º", async () => {
	const stored = Array.from({ length: 105 }, (_, i) => ({
		entryId: `old${i}`,
		ref: "",
		prompt: `old ${i}`,
		createdAt: "2026-01-01T00:00:00Z",
	}));
	const s = await real({ stored });
	s.answers.push(undefined);
	await s.commands.get("rewind").handler("", s.ctx);
	const initialOptions = s.selects.at(-1)?.options ?? [];
	assert.equal(initialOptions.length, 100);
	assert.ok(initialOptions[0]?.includes("old 104"));
	await s.run("new1", undefined, "brand new");
	s.answers.push(undefined);
	await s.commands.get("rewind").handler("", s.ctx);
	const options = s.selects.at(-1)?.options ?? [];
	assert.equal(options.length, 100);
	assert.ok(options[0]?.endsWith("brand new"));
	assert.ok(options.at(-1)?.includes("old 6")); // old 5 and earlier were evicted
});

test("retomar com checkpoints guardados e arquivos já rastreados: continua rastreando o conjunto", async () => {
	const s = await real({ session: "resume.jsonl" });
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	await s.run("u2"); // commits a.txt
	const r = await real({ session: "resume.jsonl", cwd: s.work, stored: s.entries });
	writeFileSync(join(r.work, "a.txt"), "a-resumed");
	await r.run("u3"); // a.txt came from committedPaths: included in the snapshot
	await r.doRewind(1, choice("code")); // u2
	assert.equal(r.read("a.txt"), "a2");
});

test("retomar em outro diretório avisa e usa shadow novo; checkpoints antigos não restauram lá", async () => {
	const a = await real({ session: "moved.jsonl" });
	writeFileSync(join(a.work, "a.txt"), "a1");
	await a.run("u1", async () => {
		await a.edit("a.txt", "a2");
	});
	const b = await real({ session: "moved.jsonl", stored: a.entries });
	assert.ok(
		b.notes.some(([m, l]) => m.includes(`foram gravados em ${a.work}`) && m.includes(b.work) && l === "warning"),
	);
	writeFileSync(join(b.work, "a.txt"), "b-file");
	await b.doRewind(0, choice("code"));
	assert.equal(b.read("a.txt"), "b-file"); // never overwrites another directory's work tree
});

test("fork: session_start herda os refs do shadow pai e session_before_fork restaura o código", async () => {
	const p = await real({ session: "parent.jsonl" });
	writeFileSync(join(p.work, "a.txt"), "a1");
	await p.run("u1", async () => {
		await p.edit("a.txt", "a2");
	});
	await p.run("u2");
	const f = await real({ session: "child.jsonl", cwd: p.work, stored: p.entries });
	await f.fire("session_start", { reason: "fork", previousSessionFile: p.sessionFile });
	const answers = f.answers;
	answers.push(YES);
	await f.fire("session_before_fork", { entryId: "u1" });
	assert.equal(f.read("a.txt"), "a1");
	assert.deepEqual(f.notes.at(-1), ["Código restaurado para este ponto", "info"]);
	assert.equal(f.selects.at(-1)?.title, ASK);
	// fork from a session whose parent no longer exists: continues without failing
	await assert.doesNotReject(async () => {
		await f.fire("session_start", { reason: "fork", previousSessionFile: join(tmp, "ghost.jsonl") });
	});
});

test("session_before_fork: recusa, sem UI, sem ref, entrada desconhecida, snapshot vazio e falha do git", async () => {
	const s = await real({
		stored: [
			{ entryId: "noref", ref: "", prompt: "p", createdAt: "x" },
			{ entryId: "bad", ref: "refs/nycode/checkpoints/nope", prompt: "p", createdAt: "x" },
		],
	});
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1"); // empty snapshot
	const asked = () => s.selects.length;
	s.answers.push(NO);
	await s.fire("session_before_fork", { entryId: "u1" });
	assert.equal(s.notes.at(-1)?.[0] === "Código restaurado para este ponto", false);
	const n = asked();
	await s.fire("session_before_fork", { entryId: "noref" });
	await s.fire("session_before_fork", { entryId: "unknown" });
	await s.fire("session_before_fork", { entryId: "u1" }, { ...s.ctx, hasUI: false });
	assert.equal(asked(), n);
	s.answers.push(YES);
	await s.fire("session_before_fork", { entryId: "u1" });
	assert.deepEqual(s.notes.at(-1), ["Este ponto não tem arquivos · o código não foi alterado", "warning"]);
	// bad ref: ls-tree fails, checkout fails
	s.answers.push(YES);
	await s.fire("session_before_fork", { entryId: "bad" });
	assert.ok(s.notes.at(-1)?.[0].startsWith("Não foi possível restaurar o código:"));
});

test("session_before_tree com git real restaura o arquivo; falha de init desativa com aviso", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	await s.run("u2");
	s.answers.push(YES);
	await s.fire("session_before_tree", { preparation: { targetId: "u1" } });
	assert.equal(s.read("a.txt"), "a1");
	const d = await real({ fail: (a) => (a.includes("init") ? { code: 1, stderr: "no git here" } : undefined) });
	assert.deepEqual(
		d.notes.find(([m]) => m.startsWith("Checkpoints desligados")),
		["Checkpoints desligados: no git here", "warning"],
	);
	const e = await real({ fail: (a) => (a.includes("init") ? { code: 1, stderr: "" } : undefined) });
	assert.ok(e.notes.some(([m]) => m === "Checkpoints desligados: git init failed"));
});

test("add falha em um pathspec: os demais são snapshotados e o recusado sai do conjunto", async () => {
	let reject = false;
	const s = await real({
		fail: (a) => (reject && a.includes("add") && a.includes("bad.txt") ? { code: 128 } : undefined),
	});
	writeFileSync(join(s.work, "good.txt"), "g1");
	writeFileSync(join(s.work, "bad.txt"), "b1");
	await s.run("u1", async () => {
		await s.edit("good.txt", "g2");
		await s.edit("bad.txt", "b2");
	});
	reject = true;
	await s.run("u2", async () => {
		await s.edit("good.txt", "g3");
	});
	assert.equal(s.appended.length, 2);
	await s.doRewind(0, choice("code")); // u2 = state before edit g3
	assert.equal(s.read("good.txt"), "g2");
	// everything rejected: file leaves the tracked set and subsequent checkpoints remain possible
	const t = await real({ fail: (a) => (a.includes("add") ? { code: 128 } : undefined) });
	writeFileSync(join(t.work, "x.txt"), "x1");
	await t.run("u1", async () => {
		await t.edit("x.txt", "x2");
	});
	await t.run("u2");
	assert.equal(t.appended.length, 2);
});

test("commit que falha não registra checkpoint (sem ref obsoleto)", async () => {
	const s = await real({ fail: (a) => (a.includes("commit") ? { code: 1 } : undefined) });
	await s.run("u1");
	assert.equal(s.appended.length, 0);
});

test("arquivo em repositório aninhado é indexado diretamente e restaurado", async () => {
	const s = await real();
	mkdirSync(join(s.work, "sub"));
	git(join(s.work, "sub"), "init", "-q", "-b", "main");
	writeFileSync(join(s.work, "sub", "n.txt"), "n1");
	await s.run("u1", async () => {
		await s.edit("sub/n.txt", "n2");
	});
	await s.run("u2");
	writeFileSync(join(s.work, "sub", "n.txt"), "n3");
	await s.doRewind(1, choice("code"));
	assert.equal(s.read("sub/n.txt"), "n1");
});

test("session_shutdown: sessão efêmera remove o shadow só ao sair; sessão nomeada o mantém", async () => {
	const e = await real({ session: null });
	const shadow = join(AGENT, "checkpoints", ckpt.sessionSlug(undefined));
	assert.ok(existsSync(shadow));
	await e.fire("session_shutdown", { reason: "reload" });
	assert.ok(existsSync(shadow));
	await e.fire("session_shutdown", { reason: "quit" });
	assert.ok(!existsSync(shadow));
	const n = await real({ session: "named.jsonl" });
	await n.fire("session_shutdown", { reason: "quit" });
	assert.ok(existsSync(join(AGENT, "checkpoints", "named.jsonl")));
});

test("fora de um repo git não há exclude para espelhar e o fluxo segue", async () => {
	const s = await real({ gitRepo: false });
	writeFileSync(join(s.work, "a.txt"), "a1");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	await s.run("u2");
	await s.doRewind(1, choice("code"));
	assert.equal(s.read("a.txt"), "a1");
});
