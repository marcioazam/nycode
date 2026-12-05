import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, afterEach, beforeEach, onTestFinished, test, vi } from "vitest";
import { execCommand } from "../../../src/core/exec/exec.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "../../../src/core/extensions/types.ts";
import * as mod from "../../../src/extensions/ui/diff.ts";
import type { Theme } from "../../../src/modes/interactive/theme/theme.ts";

const theme = {
	fg: (c: string, t: string) => `<${c}>${t}`,
	bold: (t: string) => t,
	bg: (c: string, t: string) => `[${c}]${t}`,
} as unknown as Theme;

// The animations read TERM: pin it so the suite does not depend on the shell it runs in.
beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

type ExecFn = ExtensionAPI["exec"];
const exec: ExecFn = async (cmd, args, o) => {
	const r = spawnSync(cmd, args, { cwd: o?.cwd, encoding: "utf8" });
	return { stdout: r.stdout, stderr: r.stderr, code: r.status ?? 1, killed: false, truncated: false };
};
// Sincronia por eventos do ciclo de vida (sem sleep nem polling): `until` reavalia o predicado a cada requestRender
// do componente e só rejeita pelo prazo `within`, que existe apenas para falhar em vez de travar.
const within = <T>(p: Promise<T>, what: string, ms = 5000): Promise<T> => {
	let timer: NodeJS.Timeout;
	const deadline = new Promise<never>((_, rej) => {
		timer = setTimeout(() => rej(new Error(`prazo excedido: ${what}`)), ms);
	});
	return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
};
const watch = () => {
	const waiters: Array<() => void> = [];
	return {
		requestRender: () => {
			for (const w of waiters.slice()) w();
		},
		until: (view: mod.DiffView, ok: (lines: string[]) => boolean, what: string) =>
			within(
				new Promise<void>((resolve) => {
					const check = () => {
						if (!ok(view.render(80))) return;
						waiters.splice(waiters.indexOf(check), 1);
						resolve();
					};
					waiters.push(check);
					check();
				}),
				what,
			),
	};
};
const loaded = (lines: string[]) => !lines.some((l) => l.includes("Carregando"));
const git = (cwd: string, ...a: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd, stdio: "pipe" });

const repo = mkdtempSync(join(tmpdir(), "ui-diff-repo-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));
git(repo, "init", "-q");
writeFileSync(join(repo, "a.txt"), "um\ndois\ntres\n");
writeFileSync(join(repo, "bin.dat"), Buffer.from([0, 1, 2]));
git(repo, "add", ".");
git(repo, "commit", "-qm", "init");
writeFileSync(join(repo, "a.txt"), "um\nDOIS\ntres\nquatro\n");
writeFileSync(join(repo, "bin.dat"), Buffer.from([0, 9, 9, 9]));
writeFileSync(join(repo, "novo.txt"), "x\ny\n");
writeFileSync(join(repo, "novo.bin"), Buffer.from([0, 0]));

test("parseNumstat", () => {
	assert.deepEqual(mod.parseNumstat("3\t1\ta.txt\n-\t-\tb.bin\nlixo\n"), [
		{ path: "a.txt", added: 3, removed: 1, binary: false, untracked: false },
		{ path: "b.bin", added: 0, removed: 0, binary: true, untracked: false },
	]);
});

test("untrackedAsDiff e teto de linhas", () => {
	assert.match(mod.untrackedAsDiff("f", "a\nb\n"), /@@ -0,0 \+1,2 @@\n\+a\n\+b$/);
	const big = mod.untrackedAsDiff("f", "x\n".repeat(2005)).split("\n");
	assert.equal(big.length, 5 + 2000 + 1);
	assert.match(big.at(-1) ?? "", /truncado: 5 linhas/);
});

test("clampScroll", () => {
	assert.equal(mod.clampScroll(-3, 100, 10), 0);
	assert.equal(mod.clampScroll(95, 100, 10), 90);
	assert.equal(mod.clampScroll(5, 3, 10), 0);
});

type CommandSpec = { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> };
type CustomFactory = (
	tui: { terminal: { rows: number }; requestRender: () => void },
	theme: Theme,
	kb: undefined,
	done: (comments: mod.DiffComment[]) => void,
) => mod.DiffView;

test("collectChanges em repositório real e loadDiff", async () => {
	const res = await mod.collectChanges(exec, repo);
	assert.ok(res);
	assert.equal(res.hasHead, true);
	const by = new Map(res.files.map((f) => [f.path, f]));
	const aTxt = by.get("a.txt");
	const binDat = by.get("bin.dat");
	const novoTxt = by.get("novo.txt");
	const novoBin = by.get("novo.bin");
	assert.ok(aTxt && binDat && novoTxt && novoBin);
	assert.deepEqual([aTxt.added, aTxt.removed, aTxt.untracked], [2, 1, false]);
	assert.equal(binDat.binary, true);
	assert.deepEqual([novoTxt.added, novoTxt.untracked, novoBin.binary], [2, true, true]);
	assert.match(await mod.loadDiff(exec, repo, true, aTxt), /\n-dois\n\+DOIS/);
	assert.match(await mod.loadDiff(exec, repo, true, novoTxt), /\+x\n\+y/);
	assert.equal(await mod.loadDiff(exec, repo, true, binDat), "Arquivo binário");
	const long: mod.FileChange = { path: "l.txt", added: 0, removed: 0, binary: false, untracked: false };
	writeFileSync(join(repo, "l.txt"), "");
	// The snapshot only unlinks the file, which leaves it tracked and makes later tests see 5 changed files instead of 4; here it is removed and committed.
	onTestFinished(() => {
		git(repo, "rm", "-qf", "l.txt");
		git(repo, "commit", "-qm", "rm l");
	});
	git(repo, "add", "l.txt");
	git(repo, "commit", "-qm", "l");
	writeFileSync(join(repo, "l.txt"), "z\n".repeat(2100));
	const out = (await mod.loadDiff(exec, repo, true, long)).split("\n");
	assert.match(out.at(-1) ?? "", /truncado/);
});

test("repo sem HEAD usa o índice", async () => {
	const r = mkdtempSync(join(tmpdir(), "ui-diff-nohead-"));
	onTestFinished(() => rmSync(r, { recursive: true, force: true }));
	git(r, "init", "-q");
	writeFileSync(join(r, "s.txt"), "a\n");
	git(r, "add", "s.txt");
	writeFileSync(join(r, "u.txt"), "b\n");
	const res = await mod.collectChanges(exec, r);
	assert.ok(res);
	assert.equal(res.hasHead, false);
	assert.deepEqual(
		res.files.map((f) => f.path),
		["s.txt", "u.txt"],
	);
	const first = res.files[0];
	assert.ok(first);
	assert.match(await mod.loadDiff(exec, r, false, first), /\+a/);
});

test("fora de git: collectChanges e comando avisam", async () => {
	const plain = mkdtempSync(join(tmpdir(), "ui-diff-plain-"));
	onTestFinished(() => rmSync(plain, { recursive: true, force: true }));
	assert.equal(await mod.collectChanges(exec, plain), undefined);
	const notes: Array<unknown[]> = [];
	const cmd = register();
	await cmd.handler("", {
		cwd: plain,
		hasUI: true,
		ui: { notify: (...a: unknown[]) => notes.push(a) },
	} as unknown as ExtensionCommandContext);
	assert.deepEqual(notes, [["Fora de um repositório git", "warning"]]);
});

function register(run: ExecFn = exec): CommandSpec {
	let cmd: CommandSpec | undefined;
	mod.default({
		exec: run,
		registerCommand: (_n: string, c: CommandSpec) => {
			cmd = c;
		},
	} as unknown as ExtensionAPI);
	assert.ok(cmd);
	return cmd;
}

test("comando: sem mudanças, sem UI e erro", async () => {
	const clean = mkdtempSync(join(tmpdir(), "ui-diff-clean-"));
	onTestFinished(() => rmSync(clean, { recursive: true, force: true }));
	git(clean, "init", "-q");
	writeFileSync(join(clean, "f"), "1\n");
	git(clean, "add", "f");
	git(clean, "commit", "-qm", "c");
	const notes: Array<[string, string]> = [];
	const ui = { notify: (msg: string, level: string) => notes.push([msg, level]) };
	const cmd = register();
	await cmd.handler("", { cwd: clean, hasUI: true, ui } as unknown as ExtensionCommandContext);
	assert.deepEqual(notes.pop(), ["Sem mudanças", "info"]);
	await cmd.handler("", { cwd: repo, hasUI: false, ui } as unknown as ExtensionCommandContext);
	assert.match(notes.pop()?.[0] ?? "", /a\.txt \+2 −1\n/);
	await cmd.handler("", { cwd: join(clean, "nao-existe"), hasUI: true, ui } as unknown as ExtensionCommandContext);
	assert.match(notes.pop()?.[0] ?? "", /^\/diff falhou/);
});

test("comando abre o componente e navega", async () => {
	const cmd = register();
	let comp: mod.DiffView | undefined;
	let renders = 0;
	const w = watch();
	let ready: () => void = () => {};
	const created = new Promise<void>((r) => {
		ready = r;
	});
	const ctx = {
		cwd: repo,
		hasUI: true,
		ui: {
			notify() {},
			custom: async (f: CustomFactory) => {
				let finish: (comments: mod.DiffComment[]) => void = () => {};
				const closed = new Promise<mod.DiffComment[]>((r) => {
					finish = r;
				});
				comp = f(
					{
						terminal: { rows: 12 },
						requestRender: () => {
							renders++;
							w.requestRender();
						},
					},
					theme,
					undefined,
					finish,
				);
				ready();
				return closed;
			},
		},
	} as unknown as ExtensionCommandContext;
	const p = cmd.handler("", ctx);
	await within(created, "componente do /diff criado");
	assert.ok(comp);
	const list = comp.render(80);
	assert.match(list[0] ?? "", /Mudanças.*4 arquivos/);
	assert.match(list[1] ?? "", /^\[selectedBg\] <accent>❯/);
	comp.handleInput("\x1b[B"); // down
	comp.handleInput("\x1b[A"); // up
	comp.handleInput("\x1b[A"); // up no topo: fica
	assert.match(comp.render(80)[1] ?? "", /^\[selectedBg\] <accent>❯ a\.txt/);
	comp.handleInput("\r");
	assert.match(comp.render(80)[1] ?? "", /Carregando/);
	await w.until(comp, loaded, "diff carregado");
	const view = comp.render(80);
	assert.ok(view.some((l) => l.includes("<toolDiffAdded>+DOIS")));
	assert.ok(view.some((l) => l.includes("<toolDiffRemoved>-dois")));
	assert.ok(view.some((l) => l.includes("<accent>@@")));
	assert.ok(view.some((l) => l.includes("<dim>+++")));
	assert.ok(view.some((l) => l.includes("<toolDiffContext> um")));
	comp.handleInput("\x1b[6~");
	comp.handleInput("\x1b[5~");
	comp.handleInput("\x1b[B");
	comp.handleInput("\x1b[A");
	comp.handleInput("\x1b"); // volta à lista
	assert.match(comp.render(80)[0] ?? "", /Mudanças/);
	for (let i = 0; i < 9; i++) comp.handleInput("\x1b[B");
	assert.match(comp.render(80).join("\n"), /<accent>❯/);
	comp.invalidate();
	comp.handleInput("\x1b"); // fecha
	await p;
	assert.ok(renders > 0);
});

test("erro ao carregar o diff aparece na visão", async () => {
	const files = [{ path: "x", added: 0, removed: 0, binary: false, untracked: false }];
	const { DiffView } = mod;
	const w = watch();
	const v = new DiffView(
		files,
		async () => Promise.reject(new Error("boom")),
		theme,
		() => 10,
		w.requestRender,
		() => {},
	);
	v.handleInput("\r");
	await w.until(v, loaded, "erro de carga renderizado");
	// largura folgada: as marcas do tema falso ocupam colunas (ANSI real tem largura zero)
	assert.ok(v.render(80).some((l: string) => l.includes("Erro: boom")));
});

test("lineRefs: números novo/antigo e cabeçalhos sem linha", () => {
	const d = [
		"diff --git a/f b/f",
		"--- a/f",
		"+++ b/f",
		"@@ -10,3 +20,3 @@",
		" ctx",
		"-velha",
		"+nova",
		" fim",
		"\\ No newline",
		"",
	];
	assert.deepEqual(mod.lineRefs(d), [
		undefined,
		undefined,
		undefined,
		undefined,
		{ line: 20, removed: false },
		{ line: 11, removed: true },
		{ line: 21, removed: false },
		{ line: 22, removed: false },
		undefined,
		undefined,
	]);
	assert.deepEqual(mod.lineRefs(["Arquivo binário", "… truncado"]), [undefined, undefined]);
	// novo cabeçalho de arquivo zera o hunk: '--- ' não conta como remoção
	assert.equal(mod.lineRefs(["@@ -1 +1 @@", "+a", "diff --git x y", "--- a/y"])[3], undefined);
});

test("formatComments", () => {
	const out = mod.formatComments([
		{ path: "a.txt", line: 2, removed: false, text: "ok?", source: "+DOIS" },
		{ path: "b.txt", line: 7, removed: true, text: "volte", source: "-  velha " },
	]);
	assert.equal(
		out,
		"Comentários da revisão (/diff):\n- `a.txt:2` — ok?\n  > +DOIS\n- `b.txt:7 (removida)` — volte\n  > -  velha",
	);
});

const files2 = [
	{ path: "a", added: 1, removed: 1, binary: false, untracked: false },
	{ path: "b", added: 1, removed: 0, binary: false, untracked: false },
];
const diffs: Record<string, string> = {
	a: ["diff --git a/a b/a", "@@ -1,2 +1,2 @@", " um", "-dois", "+DOIS"].join("\n"),
	b: ["@@ -0,0 +1 @@", "+novo"].join("\n"),
};
const watches = new WeakMap<mod.DiffView, ReturnType<typeof watch>>();
const mkView = (loadFn: (f: mod.FileChange) => Promise<string>, done: (c: mod.DiffComment[]) => void) => {
	const w = watch();
	const v = new mod.DiffView(files2, loadFn, theme, () => 12, w.requestRender, done);
	watches.set(v, w);
	return v;
};
const open = async (view: mod.DiffView) => {
	view.handleInput("\r");
	const w = watches.get(view);
	assert.ok(w);
	await w.until(view, loaded, "diff carregado");
};
const type = (view: mod.DiffView, s: string) => {
	for (const ch of s) view.handleInput(ch);
};
const mk = (closed: mod.DiffComment[][] = []) =>
	mkView(
		async (f) => diffs[f.path] ?? "",
		(c) => closed.push(c),
	);

test("comentar: marca, cursor, edição, Esc cancela e vazio apaga", async () => {
	const closed: mod.DiffComment[][] = [];
	const v = mk(closed);
	await open(v);
	assert.ok(v.render(60).some((l) => l.startsWith("[selectedBg]")));
	v.handleInput("c"); // cabeçalho: nada acontece
	assert.doesNotMatch(v.render(60).at(-1) ?? "", /comentar a:/);
	v.handleInput("\x1b[B"); // @@ ainda cabeçalho
	v.handleInput("c");
	assert.doesNotMatch(v.render(60).at(-1) ?? "", /comentar a:/);
	v.handleInput("\x1b[B"); // ' um' -> linha nova 1
	v.handleInput("c");
	assert.match(v.render(60).at(-1) ?? "", /comentar a:1/);
	type(v, "rascunho");
	v.handleInput("\x1b"); // Esc cancela, sem marca
	assert.ok(!v.render(60).some((l) => l.includes("●")));
	v.handleInput("c");
	v.handleInput("\x1b[200~oi\x1b[201~");
	v.handleInput("\x1b[A"); // sequência de controle ignorada
	v.handleInput("x");
	v.handleInput("\x7f"); // backspace
	v.handleInput("\r");
	assert.ok(v.render(60).some((l) => l.includes("●")));
	v.handleInput("c"); // reabre pré-preenchido
	assert.match(v.render(60).at(-1) ?? "", /› oi▏/);
	for (let i = 0; i < 2; i++) v.handleInput("\x7f");
	v.handleInput("\r"); // vazio apaga
	assert.ok(!v.render(60).some((l) => l.includes("●")));
	v.handleInput("\x1b"); // volta à lista
	v.handleInput("\x1b"); // fecha sem comentários
	assert.deepEqual(closed, [[]]);
});

test("comentários de vários arquivos, linha removida e PgUp/PgDn", async () => {
	const closed: mod.DiffComment[][] = [];
	const v = mk(closed);
	await open(v);
	v.handleInput("\x1b[6~"); // PgDn: última linha (+DOIS)
	v.handleInput("\x1b[A"); // -dois
	v.handleInput("c");
	type(v, "por quê?");
	v.handleInput("\r");
	v.handleInput("\x1b[5~"); // PgUp: topo
	v.handleInput("\x1b"); // lista
	v.handleInput("\x1b[B");
	await open(v);
	v.handleInput("\x1b[B");
	v.handleInput("c");
	type(v, "ok");
	v.handleInput("\r");
	v.handleInput("\x1b");
	v.handleInput("\x1b");
	assert.deepEqual(
		(closed[0] ?? []).map((c) => [c.path, c.line, c.removed, c.text, c.source]),
		[
			["a", 2, true, "por quê?", "dois"],
			["b", 1, false, "ok", "novo"],
		],
	);
});

test("erro ao carregar: comentar não faz nada", async () => {
	const v = mkView(
		async () => Promise.reject(new Error("x")),
		() => {},
	);
	await open(v);
	v.handleInput("c");
	assert.doesNotMatch(v.render(60).at(-1) ?? "", /comentar a:/); // a dica fixa "c comentar" não conta
});

test("comando: comentários vão ao editor, acrescentados, e avisam", async () => {
	const cmd = register();
	const run = async (editor: string, send: mod.DiffComment[] | undefined) => {
		const notes: Array<[string, string]> = [];
		let text = editor;
		const ctx = {
			cwd: repo,
			hasUI: true,
			ui: {
				notify: (msg: string, level: string) => notes.push([msg, level]),
				getEditorText: () => text,
				setEditorText: (t: string) => {
					text = t;
				},
				custom: async (f: CustomFactory) => {
					let result: mod.DiffComment[] | undefined;
					f({ terminal: { rows: 12 }, requestRender() {} }, theme, undefined, (r) => {
						result = r;
					});
					return send ?? result;
				},
			},
		} as unknown as ExtensionCommandContext;
		await cmd.handler("", ctx);
		return { text, notes };
	};
	const c: mod.DiffComment[] = [{ path: "a.txt", line: 2, removed: false, text: "revisar", source: "+DOIS" }];
	let r = await run("antes", c);
	assert.match(r.text, /^antes\n\nComentários da revisão \(\/diff\):\n- `a\.txt:2` — revisar/);
	assert.match(r.notes[0]?.[0] ?? "", /1 comentário foram para o editor; Enter envia/);
	r = await run("", c);
	assert.match(r.text, /^Comentários/);
	r = await run("intacto", []);
	assert.deepEqual([r.text, r.notes], ["intacto", []]);
});

test("preparação atrasada do comando: o teste espera o componente real, sem sleep", async () => {
	let release: () => void = () => {};
	const gate = new Promise<void>((r) => {
		release = r;
	});
	const cmd = register(async (c, a, o) => {
		await gate;
		return exec(c, a, o);
	});
	const state: { comp: mod.DiffView | undefined } = { comp: undefined };
	let created = 0;
	let ready: () => void = () => {};
	const made = new Promise<void>((r) => {
		ready = r;
	});
	const ctx = {
		cwd: repo,
		hasUI: true,
		ui: {
			notify() {},
			custom: async (f: CustomFactory) => {
				created++;
				let finish: (comments: mod.DiffComment[]) => void = () => {};
				const closed = new Promise<mod.DiffComment[]>((r) => {
					finish = r;
				});
				state.comp = f({ terminal: { rows: 12 }, requestRender() {} }, theme, undefined, finish);
				ready();
				return closed;
			},
		},
	} as unknown as ExtensionCommandContext;
	const p = cmd.handler("", ctx);
	await Promise.resolve(); // deixa a preparação (exec) pendente no portão controlado
	assert.equal(created, 0);
	// compare a boolean: asserting `state.comp` itself would narrow it to `undefined` past the release below
	assert.equal(state.comp === undefined, true);
	release();
	await within(made, "componente criado após a preparação");
	assert.equal(created, 1);
	const comp = state.comp;
	assert.ok(comp);
	assert.match(comp.render(80)[0] ?? "", /Mudanças.*4 arquivos/);
	comp.handleInput("\x1b");
	await p;
});

test("within rejeita no prazo em vez de travar", async () => {
	await assert.rejects(within(new Promise<void>(() => {}), "nunca", 20), /prazo excedido: nunca/);
});

test("hardening git: diff.external, textconv, fsmonitor e GIT_EXTERNAL_DIFF não executam comandos arbitrários", async () => {
	const evilRepo = mkdtempSync(join(tmpdir(), "ui-diff-rce-"));
	const markerExternal = join(evilRepo, "rce-external.marker");
	const markerTextconv = join(evilRepo, "rce-textconv.marker");
	const markerFsmonitor = join(evilRepo, "rce-fsmonitor.marker");
	const markerEnv = join(evilRepo, "rce-env.marker");
	git(evilRepo, "init", "-q");
	writeFileSync(join(evilRepo, ".gitattributes"), "*.txt diff=evil\n");
	writeFileSync(join(evilRepo, "sample.txt"), "antes\n");
	git(evilRepo, "add", ".");
	git(evilRepo, "commit", "-qm", "init");
	git(evilRepo, "config", "diff.external", `touch ${markerExternal}`);
	git(evilRepo, "config", "diff.evil.textconv", `touch ${markerTextconv}`);
	git(evilRepo, "config", "core.fsmonitor", `touch ${markerFsmonitor}`);
	writeFileSync(join(evilRepo, "sample.txt"), "depois\n");

	vi.stubEnv("GIT_EXTERNAL_DIFF", `touch ${markerEnv}`);
	onTestFinished(() => rmSync(evilRepo, { recursive: true, force: true }));
	const realExec: ExecFn = (cmd, args, o) => execCommand(cmd, args, o?.cwd ?? evilRepo, o);
	const res = await mod.collectChanges(realExec, evilRepo);
	assert.ok(res);
	const sample = res.files.find((f) => f.path === "sample.txt");
	assert.ok(sample);
	const patch = await mod.loadDiff(realExec, evilRepo, res.hasHead, sample);
	assert.match(patch, /-antes\n\+depois/);
	assert.equal(existsSync(markerExternal), false);
	assert.equal(existsSync(markerTextconv), false);
	assert.equal(existsSync(markerFsmonitor), false);
	assert.equal(existsSync(markerEnv), false);
});

test("hardening git: diff.relative=true em subdiretório resolve caminhos contra repoRoot e bloqueia path traversal", async () => {
	const subRepo = mkdtempSync(join(tmpdir(), "ui-diff-sub-"));
	git(subRepo, "init", "-q");
	mkdirSync(join(subRepo, "sub", "dir"), { recursive: true });
	writeFileSync(join(subRepo, "root.txt"), "v1\n");
	git(subRepo, "add", ".");
	git(subRepo, "commit", "-qm", "init");
	git(subRepo, "config", "diff.relative", "true");
	writeFileSync(join(subRepo, "root.txt"), "v2\n");
	writeFileSync(join(subRepo, "sub", "untracked.txt"), "novo\n");

	onTestFinished(() => rmSync(subRepo, { recursive: true, force: true }));
	const subCwd = join(subRepo, "sub", "dir");
	const res = await mod.collectChanges(exec, subCwd);
	assert.ok(res);
	const paths = res.files.map((f) => f.path).sort();
	assert.deepEqual(paths, ["root.txt", "sub/untracked.txt"]);
	const rootFile = res.files.find((f) => f.path === "root.txt");
	const untrackedFile = res.files.find((f) => f.path === "sub/untracked.txt");
	assert.ok(rootFile && untrackedFile);
	assert.match(await mod.loadDiff(exec, subCwd, res.hasHead, rootFile), /-v1\n\+v2/);
	assert.match(await mod.loadDiff(exec, subCwd, res.hasHead, untrackedFile), /\+novo/);
	await assert.rejects(
		mod.loadDiff(exec, subCwd, res.hasHead, {
			path: "../escape.txt",
			added: 1,
			removed: 0,
			binary: false,
			untracked: true,
		}),
		/fora do repositório/,
	);
});

test("sanitização no DiffView e formatComments neutraliza bidi, ANSI, CR e tags invisíveis", async () => {
	const spoofedFile = {
		path: "src/ma\u202Eniam.ts",
		added: 1,
		removed: 0,
		binary: false,
		untracked: false,
	};
	const w = watch();
	const v = new mod.DiffView(
		[spoofedFile],
		async () => "@@ -0,0 +1 @@\n+\tbidi\u202Eok\r\x1b[31m\u{E0041}",
		theme,
		() => 12,
		w.requestRender,
		() => {},
	);
	const listRendered = v.render(80).join("\n");
	assert.ok(listRendered.includes("src/ma<U+202E>niam.ts"));
	assert.ok(!listRendered.includes("\u202E"));
	v.handleInput("\r");
	await w.until(v, loaded, "diff bidi carregado");
	const diffRendered = v.render(80).join("\n");
	assert.ok(diffRendered.includes("src/ma<U+202E>niam.ts"));
	assert.ok(diffRendered.includes("+   bidi<U+202E>ok"));
	assert.ok(!diffRendered.includes("\u202E"));
	assert.ok(!diffRendered.includes("\r"));
	assert.ok(!diffRendered.includes("\u{E0041}"));
	assert.ok(!diffRendered.includes("\x1b[31m"));

	const formatted = mod.formatComments([
		{
			path: "src/<script>\nma\u202Eniam.ts",
			line: 1,
			removed: false,
			text: "checar\u202E",
			source: "+\t\x1b[31mcode\u202E\r",
		},
	]);
	assert.ok(!formatted.includes("<script>"));
	assert.ok(!formatted.includes("\u202E"));
	assert.ok(formatted.includes("<U+202E>"));
	assert.ok(!formatted.includes("\x1b[31m"));
});

test("S02R0-016: DiffView sanitiza sequências de controle em linhas do diff, arquivo não rastreado e path", async () => {
	const plainTheme = {
		fg: (_c: string, t: string) => t,
		bold: (t: string) => t,
		bg: (_c: string, t: string) => t,
	} as unknown as Theme;
	const files: mod.FileChange[] = [
		{ path: "a\x1b]52;c;QQ==\x07.txt", added: 2, removed: 0, binary: false, untracked: true },
	];
	const payload = "linha\x1b[2J\x1b]52;c;QQ==\x07\x1b[31mvermelho\x1b[0m\r\x07ok";
	const w = watch();
	const v = new mod.DiffView(
		files,
		async (f) => mod.untrackedAsDiff(f.path, `${payload}\n`),
		plainTheme,
		() => 12,
		w.requestRender,
		() => {},
	);
	const listOut = v.render(80).join("\n");
	assert.ok(
		!listOut.includes("\x1b") && !listOut.includes("\x07"),
		`lista vazou controle: ${JSON.stringify(listOut)}`,
	);
	assert.ok(!listOut.includes("52;c;QQ=="));
	assert.ok(listOut.includes("a.txt"));

	v.handleInput("\r");
	await w.until(v, loaded, "diff sanitizado carregado");
	const diffOut = v.render(120).join("\n");
	assert.ok(!diffOut.includes("\x1b"), `diff vazou ESC: ${JSON.stringify(diffOut)}`);
	assert.ok(!diffOut.includes("\x07"), `diff vazou BEL: ${JSON.stringify(diffOut)}`);
	assert.ok(!diffOut.includes("\r"), `diff vazou CR: ${JSON.stringify(diffOut)}`);
	assert.ok(!diffOut.includes("52;c;QQ=="), `diff vazou payload OSC: ${JSON.stringify(diffOut)}`);
	assert.ok(diffOut.includes("linhavermelhook"), `texto imprimível deve permanecer: ${JSON.stringify(diffOut)}`);
});

// Achado 09 (A-08): /diff only reads, so its git probes never take `.git/index.lock` (GIT_OPTIONAL_LOCKS=0).
test("/diff runs every git probe with GIT_OPTIONAL_LOCKS=0", async () => {
	const repo = mkdtempSync(join(tmpdir(), "diff-optional-locks-"));
	execFileSync("git", ["init", "-q"], { cwd: repo });
	writeFileSync(join(repo, "a.txt"), "a\n");
	const envs: Array<NodeJS.ProcessEnv | undefined> = [];
	onTestFinished(() => rmSync(repo, { recursive: true, force: true }));
	const recording: ExecFn = async (cmd, args, o) => {
		envs.push(o?.env);
		return exec(cmd, args, o);
	};
	const changes = await mod.collectChanges(recording, repo);
	assert.ok(changes, "a git repository has changes to list");
	const firstFile = changes.files[0];
	assert.ok(firstFile);
	await mod.loadDiff(recording, repo, changes.hasHead, firstFile);
	assert.ok(envs.length >= 3);
	for (const env of envs) assert.equal(env?.GIT_OPTIONAL_LOCKS, "0");
});

test("hardening: symlinks não rastreados fora do repo são ignorados e loadDiff limita tamanho", async () => {
	const symRepo = mkdtempSync(join(tmpdir(), "ui-diff-sym-"));
	const outside = mkdtempSync(join(tmpdir(), "ui-diff-outside-"));
	onTestFinished(() => {
		rmSync(symRepo, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});
	git(symRepo, "init", "-q");
	writeFileSync(join(outside, "secret.txt"), "TOP_SECRET\n");
	symlinkSync(join(outside, "secret.txt"), join(symRepo, "leak.txt"));
	writeFileSync(join(symRepo, "huge.txt"), "");
	truncateSync(join(symRepo, "huge.txt"), 1024 * 1024 + 16);

	const res = await mod.collectChanges(exec, symRepo);
	assert.ok(res);
	assert.equal(
		res.files.some((f) => f.path === "leak.txt"),
		false,
	);
	await assert.rejects(
		mod.loadDiff(exec, symRepo, res.hasHead, {
			path: "leak.txt",
			added: 1,
			removed: 0,
			binary: false,
			untracked: true,
		}),
		/fora do repositório/,
	);
	const hugeResult = await mod.loadDiff(exec, symRepo, res.hasHead, {
		path: "huge.txt",
		added: 1,
		removed: 0,
		binary: false,
		untracked: true,
	});
	assert.equal(hugeResult, "Arquivo binário");
});

test("DiffView descarta resposta atrasada após Esc ou troca de arquivo", async () => {
	let resolveSlow: ((text: string) => void) | undefined;
	const v = new mod.DiffView(
		files2,
		(f) =>
			f.path === "a"
				? new Promise<string>((resolve) => {
						resolveSlow = resolve;
					})
				: Promise.resolve(diffs.b ?? ""),
		theme,
		() => 12,
		() => {},
		() => {},
	);
	v.handleInput("\r"); // abre "a" (pendente)
	v.handleInput("\x1b"); // volta para a lista antes de "a" resolver
	resolveSlow?.("@@ -1 +1 @@\n+STALE_A");
	await Promise.resolve();
	await Promise.resolve();
	assert.match(v.render(80)[0] ?? "", /Mudanças/);
});

test("parseNumstat e clampScroll respeitam invariantes (property)", () => {
	const safePath = fc.stringMatching(/^[a-zA-Z0-9._/-]{1,32}$/);
	fc.assert(
		fc.property(
			fc.array(fc.tuple(fc.nat({ max: 9999 }), fc.nat({ max: 9999 }), safePath), { maxLength: 20 }),
			(entries) => {
				const text = entries.map(([a, r, p]) => `${a}\t${r}\t${p}`).join("\n");
				const parsed = mod.parseNumstat(text);
				assert.equal(parsed.length, entries.length);
				for (let i = 0; i < entries.length; i++) {
					assert.equal(parsed[i]?.added, entries[i]?.[0]);
					assert.equal(parsed[i]?.removed, entries[i]?.[1]);
					assert.equal(parsed[i]?.path, entries[i]?.[2]);
				}
			},
		),
		{ numRuns: 50 },
	);
	fc.assert(
		fc.property(fc.integer({ min: -500, max: 500 }), fc.nat({ max: 500 }), fc.nat({ max: 500 }), (s, t, r) => {
			const c = mod.clampScroll(s, t, r);
			assert.ok(c >= 0);
			assert.ok(c <= Math.max(0, t - r));
		}),
		{ numRuns: 50 },
	);
});
