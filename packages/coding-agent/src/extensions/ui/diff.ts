/**
 * /diff: revisão das mudanças da sessão (working tree vs HEAD, mais não rastreados), como o /diff do Claude Code.
 * Lista de arquivos (+N/−M) e visão rolável do diff unificado.
 */

import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { matchesKey, truncateToWidth, visibleWidth } from "@nycode/tui";
import type { ExtensionAPI, ExtensionCommandContext } from "../../core/extensions/types.ts";
import { isPathInsideRoot } from "../../fs/paths.ts";
import {
	SAFE_GIT_DIFF_ARGS,
	SAFE_GIT_READONLY_FLAGS,
	SAFE_INTERNAL_GIT_CONFIG_ARGS,
	safeGitEnv,
	scrubRepoLocalGitEnv,
} from "../../git/hardened-git.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { sanitizeDiffDisplayText } from "../../text/ansi.ts";
import { isSafePromptPath } from "../../text/sanitize-invisible.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";
import { rule, teclas } from "../sheet-dialogs/sheet.ts";
import { ascii } from "../transcript-rendering/icons.ts";

export interface FileChange {
	path: string;
	added: number;
	removed: number;
	binary: boolean;
	untracked: boolean;
}

type Exec = ExtensionAPI["exec"];

const MAX_LINES = 2000;
// Untracked files above this size are listed but not read: /diff must not load a stray dump into memory.
const MAX_UNTRACKED_BYTES = 1024 * 1024;
/** `git diff --numstat`: "add\tdel\tpath"; binários vêm como "-\t-\tpath". */
export function parseNumstat(out: string): FileChange[] {
	const files: FileChange[] = [];
	for (const line of out.split("\n")) {
		const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
		const addedCol = m?.[1];
		const removedCol = m?.[2];
		const filePath = m?.[3];
		if (addedCol !== undefined && removedCol !== undefined && filePath !== undefined)
			files.push({
				path: filePath,
				added: Number(addedCol) || 0,
				removed: Number(removedCol) || 0,
				binary: addedCol === "-",
				untracked: false,
			});
	}
	return files;
}

/** Arquivo novo como diff: todas as linhas viram adições, com teto de linhas e aviso. */
export function untrackedAsDiff(path: string, content: string): string {
	const lines = content.split("\n");
	if (lines.at(-1) === "") lines.pop();
	const head = [
		`diff --git a/${path} b/${path}`,
		"new file",
		"--- /dev/null",
		`+++ b/${path}`,
		`@@ -0,0 +1,${lines.length} @@`,
	];
	const body = lines.slice(0, MAX_LINES).map((l) => `+${l}`);
	if (lines.length > MAX_LINES) body.push(`… truncado: ${lines.length - MAX_LINES} linhas a mais`);
	return [...head, ...body].join("\n");
}

export function clampScroll(scroll: number, total: number, rows: number): number {
	return Math.max(0, Math.min(scroll, total - rows));
}

const isBinary = (text: string): boolean => text.slice(0, 8000).includes("\0");

async function resolveSafeUntrackedPath(topLevel: string, relPath: string): Promise<string | undefined> {
	if (!isPathInsideRoot(topLevel, relPath)) return undefined;
	const absolutePath = resolve(topLevel, relPath);
	try {
		const [realRoot, realTarget] = await Promise.all([realpath(topLevel), realpath(absolutePath)]);
		const rel = relative(realRoot, realTarget);
		if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
		return realTarget;
	} catch {
		return undefined;
	}
}

const safeInline = (text: string): string =>
	sanitizeDiffDisplayText(sanitizarTextoPlano(text).replace(/[\t\n]+/g, " "), { preserveTabs: false });

const safeDiffLine = (text: string): string =>
	sanitizeDiffDisplayText(sanitizarTextoPlano(text)).replaceAll("\t", "   ");

/** git with hooks, fsmonitor, diff drivers and inherited repo-local `GIT_*` redirections disabled. */
const git = (exec: Exec, cwd: string, args: string[]) =>
	exec("git", [...SAFE_INTERNAL_GIT_CONFIG_ARGS, ...SAFE_GIT_READONLY_FLAGS, ...args], {
		cwd,
		timeout: 10_000,
		env: safeGitEnv(scrubRepoLocalGitEnv(process.env)),
	});

async function resolveGitRepo(exec: Exec, cwd: string): Promise<{ gitDir: string; topLevel: string } | undefined> {
	const res = await git(exec, cwd, ["rev-parse", "--is-inside-work-tree", "--absolute-git-dir", "--show-toplevel"]);
	const lines = res.stdout.trim().split("\n");
	if (res.code !== 0 || lines[0]?.trim() !== "true" || !lines[1] || !lines[2]) return undefined;
	return { gitDir: lines[1].trim(), topLevel: lines[2].trim() };
}

/** Lista as mudanças; `undefined` fora de um repositório git. */
export async function collectChanges(
	exec: Exec,
	cwd: string,
): Promise<{ files: FileChange[]; hasHead: boolean; repoRoot: string } | undefined> {
	const repo = await resolveGitRepo(exec, cwd);
	if (!repo) return undefined;
	const pinned = (args: string[]) =>
		git(exec, repo.topLevel, ["--git-dir", repo.gitDir, "--work-tree", repo.topLevel, ...args]);
	const hasHead = (await pinned(["rev-parse", "--verify", "-q", "HEAD"])).code === 0;
	const files = parseNumstat(
		(await pinned(["diff", ...SAFE_GIT_DIFF_ARGS, hasHead ? "HEAD" : "--cached", "--numstat"])).stdout,
	);
	for (const relPath of (await pinned(["ls-files", "--others", "--exclude-standard"])).stdout
		.split("\n")
		.filter(Boolean)) {
		const safePath = await resolveSafeUntrackedPath(repo.topLevel, relPath);
		if (!safePath) continue;
		const info = await stat(safePath).catch(() => undefined);
		if (!info?.isFile()) continue;
		if (info.size > MAX_UNTRACKED_BYTES) {
			files.push({ path: relPath, added: 0, removed: 0, binary: true, untracked: true });
			continue;
		}
		const text = await readFile(safePath, "utf8").catch(() => "");
		const binary = isBinary(text);
		files.push({
			path: relPath,
			added: binary ? 0 : text.split("\n").length - (text.endsWith("\n") || !text ? 1 : 0),
			removed: 0,
			binary,
			untracked: true,
		});
	}
	return { files, hasHead, repoRoot: repo.topLevel };
}

export async function loadDiff(exec: Exec, cwd: string, hasHead: boolean, f: FileChange): Promise<string> {
	if (f.binary) return "Arquivo binário";
	const repo = await resolveGitRepo(exec, cwd);
	const topLevel = repo?.topLevel ?? cwd;
	if (!isPathInsideRoot(topLevel, f.path)) {
		throw new Error("Caminho inválido fora do repositório");
	}
	if (f.untracked) {
		const safePath = await resolveSafeUntrackedPath(topLevel, f.path);
		if (!safePath) throw new Error("Caminho inválido fora do repositório");
		const info = await stat(safePath).catch(() => undefined);
		if (info && info.size > MAX_UNTRACKED_BYTES) return "Arquivo binário";
		return untrackedAsDiff(f.path, await readFile(safePath, "utf8").catch(() => ""));
	}
	const args = repo
		? [
				"--git-dir",
				repo.gitDir,
				"--work-tree",
				repo.topLevel,
				"diff",
				...SAFE_GIT_DIFF_ARGS,
				hasHead ? "HEAD" : "--cached",
				"--",
				f.path,
			]
		: ["diff", ...SAFE_GIT_DIFF_ARGS, hasHead ? "HEAD" : "--cached", "--", f.path];
	const out = (await git(exec, topLevel, args)).stdout;
	const lines = out.split("\n");
	return lines.length > MAX_LINES
		? [...lines.slice(0, MAX_LINES), `… truncado: ${lines.length - MAX_LINES} linhas a mais`].join("\n")
		: out;
}

export interface LineRef {
	line: number;
	removed: boolean;
}

export interface DiffComment extends LineRef {
	path: string;
	text: string;
	source: string;
}

/** Número de linha por linha do diff unificado (cabeçalhos `@@ -a,b +c,d @@`): `+`/contexto = novo, `-` = antigo (removed). Cabeçalhos: undefined. */
export function lineRefs(lines: string[]): (LineRef | undefined)[] {
	let oldN = 0;
	let newN = 0;
	let inHunk = false;
	return lines.map((l) => {
		const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
		if (m) {
			[oldN, newN, inHunk] = [Number(m[1]), Number(m[2]), true];
			return undefined;
		}
		if (!inHunk || !l || l.startsWith("\\") || l.startsWith("…")) return undefined;
		if (l.startsWith("-")) return { line: oldN++, removed: true };
		if (l.startsWith("diff ")) {
			inHunk = false;
			return undefined;
		}
		if (l.startsWith(" ")) oldN++; // contexto avança os dois lados
		return { line: newN++, removed: false }; // '+' e contexto
	});
}

/** Texto para o editor: uma entrada por comentário, com a linha-fonte como citação curta. */
export function formatComments(comments: DiffComment[]): string {
	const items = comments.map((c) => {
		const safePath = isSafePromptPath(c.path)
			? c.path
			: sanitizeDiffDisplayText(c.path.replace(/[<>`]/g, ""), { preserveTabs: false });
		const safeText = sanitizeDiffDisplayText(c.text, { preserveTabs: false });
		const safeSource = sanitizeDiffDisplayText(c.source, { preserveTabs: false }).trim().slice(0, 80);
		return `- \`${safePath}:${c.line}${c.removed ? " (removida)" : ""}\` — ${safeText}\n  > ${safeSource}`;
	});
	return ["Comentários da revisão (/diff):", ...items].join("\n");
}

export class DiffView {
	private cur = 0; // linha-cursor no diff aberto
	private input: string | undefined; // texto do comentário em edição; undefined = fora do modo
	private comments = new Map<string, DiffComment>();
	private refs: (LineRef | undefined)[] = [];
	private sel = 0;
	private scroll = 0;
	private loadToken = 0;
	private lines: string[] | undefined; // diff aberto; undefined = lista
	private files: FileChange[];
	private load: (f: FileChange) => Promise<string>;
	private theme: Theme;
	private rows: () => number;
	private requestRender: () => void;
	private done: (comments: DiffComment[]) => void;
	constructor(
		files: FileChange[],
		load: (f: FileChange) => Promise<string>,
		theme: Theme,
		rows: () => number,
		requestRender: () => void,
		done: (comments: DiffComment[]) => void,
	) {
		this.files = files;
		this.load = load;
		this.theme = theme;
		this.rows = rows;
		this.requestRender = requestRender;
		this.done = done;
	}

	private body(): number {
		return Math.max(3, this.rows() - 3);
	}

	render(width: number): string[] {
		const t = this.theme;
		const h = this.body();
		if (!this.lines) return this.renderList(width, h);
		const out: string[] = [];
		const f = this.files[this.sel];
		if (!f) return this.renderList(width, h);
		{
			const displayPath = safeInline(f.path);
			this.scroll = clampScroll(this.scroll, this.lines.length, h);
			out.push(t.fg("accent", t.bold(displayPath)));
			this.lines.slice(this.scroll, this.scroll + h).forEach((l, i) => {
				const n = this.scroll + i;
				const ref = this.refs[n];
				const mark = ref && this.comments.has(this.key(f.path, ref)) ? t.fg("warning", "●") : " ";
				const row = `${mark} ${this.color(safeDiffLine(l))}`;
				out.push(n === this.cur ? t.bg("selectedBg", row) : row);
			});
			const ref = this.refs[this.cur];
			out.push(
				this.input !== undefined
					? t.fg("accent", `comentar ${displayPath}:${ref?.line} › `) +
							`${safeInline(this.input)}▏ ` +
							t.fg("dim", "(Enter salva · Esc cancela)")
					: this.footer(
							width,
							` ${teclas(t, [
								["↑↓", "linha"],
								["c", "comenta"],
								["PgUp/PgDn", "página"],
								["esc", "volta"],
							])}`,
							`${this.cur + 1}/${this.lines.length}`,
						),
			);
		}
		return out.map((l) => truncateToWidth(l, width, "…"));
	}

	/** Rodapé com a posição dim à direita (some se não couber). */
	private footer(width: number, keys: string, pos: string): string {
		const gap = width - visibleWidth(keys) - pos.length - 1;
		return gap >= 2 ? keys + " ".repeat(gap) + this.theme.fg("dim", pos) : keys;
	}

	/** Lista de arquivos como folha padrão: régua `Mudanças`, `❯` + selectedBg na ativa, contagens alinhadas à direita. */
	private renderList(width: number, h: number): string[] {
		const t = this.theme;
		const flat = ascii(process.env);
		const minus = flat ? "-" : "−";
		const fitLine = (s: string) => truncateToWidth(s, width, "…");
		const padTo = (s: string) => s + " ".repeat(Math.max(0, width - visibleWidth(s)));
		const n = this.files.length;
		const sum = (k: "added" | "removed") => this.files.reduce((a, f) => a + f[k], 0);
		const total = `${n} ${n === 1 ? "arquivo" : "arquivos"} · ${t.fg("toolDiffAdded", `+${sum("added")}`)} ${t.fg("toolDiffRemoved", `${minus}${sum("removed")}`)}`;
		const out = [rule(t, width, "Mudanças", total)];
		const rows = Math.max(2, h - 1); // a régua de baixo ocupa a linha que o título antigo deixava
		const start = Math.max(0, Math.min(this.sel - Math.floor(rows / 2), n - rows));
		const shown = this.files.slice(start, start + rows);
		const wa = Math.max(0, ...shown.filter((f) => !f.binary).map((f) => `+${f.added}`.length));
		const wr = Math.max(0, ...shown.filter((f) => !f.binary).map((f) => `${minus}${f.removed}`.length));
		shown.forEach((f, i) => {
			const on = start + i === this.sel;
			const right = f.binary
				? ""
				: `${t.fg("toolDiffAdded", `+${f.added}`.padStart(wa))} ${t.fg("toolDiffRemoved", `${minus}${f.removed}`.padStart(wr))}`;
			const room = Math.max(1, width - 5 - (right ? visibleWidth(right) + 2 : 0));
			const tag = f.binary ? " · binário" : f.untracked ? " novo" : "";
			const displayPath = safeInline(f.path);
			const name = truncateToWidth(displayPath, Math.max(1, room - tag.length), "…");
			const label = f.binary ? t.fg("dim", name + tag) : name + (tag ? t.fg("dim", tag) : "");
			const body =
				label +
				(right
					? " ".repeat(Math.max(1, width - 4 - visibleWidth(name) - tag.length - visibleWidth(right))) + right
					: "");
			out.push(
				on
					? t.bg("selectedBg", padTo(fitLine(` ${t.fg("accent", flat ? ">" : "❯")} ${body}`)))
					: fitLine(`   ${body}`),
			);
		});
		out.push(
			fitLine(
				` ${teclas(t, [
					[flat ? "Enter" : "⏎", "abre"],
					["c", "comenta"],
					["esc", "fecha"],
				])}`,
			),
			rule(t, width),
		);
		return out;
	}

	private color(l: string): string {
		const t = this.theme;
		if (l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index "))
			return t.fg("dim", l);
		if (l.startsWith("@@")) return t.fg("accent", l);
		if (l.startsWith("+")) return t.fg("toolDiffAdded", l);
		if (l.startsWith("-")) return t.fg("toolDiffRemoved", l);
		return t.fg("toolDiffContext", l);
	}

	private key(path: string, r: LineRef): string {
		return `${path}:${r.line}:${r.removed}`;
	}

	/** Entrada do comentário: Enter salva (vazio apaga), Esc cancela, imprimíveis acrescentam. */
	private editComment(data: string): void {
		const f = this.files[this.sel];
		const ref = this.refs[this.cur];
		if (matchesKey(data, "escape")) this.input = undefined;
		else if (matchesKey(data, "enter")) {
			const text = (this.input ?? "").trim();
			if (f && ref) {
				const k = this.key(f.path, ref);
				if (text)
					this.comments.set(k, { path: f.path, ...ref, text, source: (this.lines?.[this.cur] ?? "").slice(1) });
				else this.comments.delete(k);
			}
			this.input = undefined;
		} else if (matchesKey(data, "backspace")) this.input = (this.input ?? "").slice(0, -1);
		else {
			const d = data.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "");
			if (!/[\x00-\x1f\x7f]/.test(d)) this.input = (this.input ?? "") + d;
		}
	}

	private moveCursor(delta: number, h: number): void {
		this.cur = Math.max(0, Math.min(this.cur + delta, (this.lines?.length ?? 1) - 1));
		if (this.cur < this.scroll) this.scroll = this.cur;
		else if (this.cur >= this.scroll + h) this.scroll = this.cur - h + 1;
	}

	handleInput(data: string): void {
		if (this.lines && this.input !== undefined) this.editComment(data);
		else if (matchesKey(data, "escape")) {
			if (!this.lines) {
				this.done([...this.comments.values()]);
				return;
			}
			this.loadToken++;
			this.lines = undefined;
		} else if (!this.lines) {
			if (matchesKey(data, "up")) this.sel = Math.max(0, this.sel - 1);
			else if (matchesKey(data, "down")) this.sel = Math.min(Math.max(0, this.files.length - 1), this.sel + 1);
			else if (matchesKey(data, "enter")) {
				const f = this.files[this.sel];
				if (!f) return;
				const token = ++this.loadToken;
				this.lines = ["Carregando…"];
				this.scroll = this.cur = 0;
				this.refs = [];
				const show = (lines: string[]) => {
					if (token !== this.loadToken) return;
					this.lines = lines;
					this.refs = lineRefs(lines);
				};
				this.load(f)
					.then(
						(d) => show(d.split("\n")),
						(e) => show([`Erro: ${e instanceof Error ? e.message : String(e)}`]),
					)
					.finally(() => {
						if (token === this.loadToken) this.requestRender();
					});
			}
		} else if (matchesKey(data, "up")) this.moveCursor(-1, this.body());
		else if (matchesKey(data, "down")) this.moveCursor(1, this.body());
		else if (matchesKey(data, "pageUp")) this.moveCursor(-this.body(), this.body());
		else if (matchesKey(data, "pageDown")) this.moveCursor(this.body(), this.body());
		else if (data === "c") {
			const ref = this.refs[this.cur];
			const f = this.files[this.sel];
			if (ref && f) this.input = this.comments.get(this.key(f.path, ref))?.text ?? "";
		}
		this.scroll = Math.max(0, this.scroll);
		this.requestRender();
	}

	invalidate(): void {}
}

export default function (nycode: ExtensionAPI): void {
	nycode.registerCommand("diff", {
		description: "Revisa as mudanças do repositório (vs HEAD) por arquivo",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			try {
				const res = await collectChanges(nycode.exec.bind(nycode), ctx.cwd);
				if (!res) return ctx.ui.notify("Fora de um repositório git", "warning");
				if (!res.files.length) return ctx.ui.notify("Sem mudanças", "info");
				if (!ctx.hasUI) {
					return ctx.ui.notify(
						res.files
							.map((f) => `${safeInline(f.path)} ${f.binary ? "binário" : `+${f.added} −${f.removed}`}`)
							.join("\n"),
						"info",
					);
				}
				const comments = await ctx.ui.custom<DiffComment[]>(
					(tui, theme, _kb, done) =>
						new DiffView(
							res.files,
							(f) => loadDiff(nycode.exec.bind(nycode), res.repoRoot, res.hasHead, f),
							theme,
							() => tui.terminal.rows,
							() => tui.requestRender(),
							done,
						),
				);
				if (comments?.length) {
					const cur = ctx.ui.getEditorText();
					ctx.ui.setEditorText(cur.trim() ? `${cur}\n\n${formatComments(comments)}` : formatComments(comments));
					ctx.ui.notify(
						`${comments.length} comentário${comments.length > 1 ? "s" : ""} foram para o editor; Enter envia (durante um turno, Enter direciona o agente)`,
						"info",
					);
				}
			} catch (e) {
				ctx.ui.notify(`/diff falhou: ${sanitizarTextoPlano(e instanceof Error ? e.message : String(e))}`, "error");
			}
		},
	});
}
