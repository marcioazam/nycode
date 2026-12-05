/**
 * /commit and /conflicts (audit finding 22). Zero tokens until invoked: no tool and no prompt text.
 *
 * - `/commit <message>` commits only the files this session changed with `edit`/`write`/`edit_lines` that git
 *   still sees as changed, with `git commit --only -- <paths>`: other staged or unstaged work in the
 *   repository (the user's, another session's) is left exactly as it was. Never `git add -A`.
 *   New files get `git add --intent-to-add` first so `--only` can take them. Hooks run.
 * - `/conflicts [path]` lists the conflict blocks (ours/base/theirs with line numbers) of the
 *   unmerged files, or of `path`, into the conversation.
 */

import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { resolveToCwd } from "../../core/tools/path-resolution.ts";
import { findConflicts, formatConflicts } from "./conflicts.ts";

/** Tools whose successful result means the session wrote the file at `input.path` (edit_lines: hashline mode). */
const WRITING_TOOLS = new Set(["edit", "write", "edit_lines"]);

export default function commitExtension(nycode: ExtensionAPI): void {
	// Absolute paths this session wrote; bash side effects are not attributable, so they are not included.
	const touched = new Set<string>();

	nycode.on("session_start", () => {
		touched.clear();
		return undefined;
	});

	nycode.on("tool_result", (event, ctx) => {
		if (!WRITING_TOOLS.has(event.toolName) || event.isError) return undefined;
		const path = (event.input as { path?: unknown }).path;
		if (typeof path === "string" && path) touched.add(resolveToCwd(path, ctx.cwd));
		return undefined;
	});

	const git = (ctx: ExtensionContext, args: string[]) => nycode.exec("git", args, { cwd: ctx.cwd });

	nycode.registerCommand("commit", {
		description: "Commit only the files this session edited (others' changes stay untouched): /commit <message>",
		handler: async (args, ctx) => {
			const message = args.trim() || (ctx.hasUI ? (await ctx.ui.input("Mensagem do commit"))?.trim() : undefined);
			if (!message) {
				ctx.ui.notify("Uso: /commit <mensagem>", "error");
				return;
			}
			const top = await git(ctx, ["rev-parse", "--show-toplevel"]);
			if (top.code !== 0) {
				ctx.ui.notify("/commit: não é um repositório git", "error");
				return;
			}
			const root = top.stdout.trim();
			const status = await git(ctx, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
			const changed = parsePorcelain(status.stdout);
			const mine = [...changed.entries()]
				.filter(([path]) => touched.has(resolve(root, path)))
				.map(([path, code]) => ({ path, untracked: code === "??" }));
			if (mine.some(({ path }) => changed.get(path)?.includes("U"))) {
				ctx.ui.notify("/commit: há conflito em arquivo desta sessão; resolva antes (/conflicts)", "error");
				return;
			}
			if (mine.length === 0) {
				ctx.ui.notify("/commit: nenhum arquivo alterado por esta sessão está pendente", "info");
				return;
			}
			const rel = (path: string) => relative(ctx.cwd, resolve(root, path)) || ".";
			const untracked = mine.filter((file) => file.untracked).map((file) => rel(file.path));
			if (untracked.length > 0) {
				const added = await git(ctx, ["add", "--intent-to-add", "--", ...untracked]);
				if (added.code !== 0) {
					ctx.ui.notify(`/commit: git add -N falhou: ${added.stderr.trim()}`, "error");
					return;
				}
			}
			const paths = mine.map((file) => rel(file.path));
			const commit = await git(ctx, ["commit", "--only", "-m", message, "--", ...paths]);
			if (commit.code !== 0) {
				// Leave the index as it was: the intent-to-add entries were only there for --only.
				if (untracked.length > 0) await git(ctx, ["reset", "-q", "--", ...untracked]);
				ctx.ui.notify(`/commit falhou: ${(commit.stderr || commit.stdout).trim()}`, "error");
				return;
			}
			ctx.ui.notify(`Commit com ${paths.length} arquivo(s): ${paths.join(", ")}`, "info");
		},
	});

	nycode.registerCommand("conflicts", {
		description: "Show the conflict blocks (ours/base/theirs) of unmerged files, or of one path",
		handler: async (args, ctx) => {
			const target = args.trim();
			let paths: string[];
			if (target) paths = [target];
			else {
				const unmerged = await git(ctx, ["diff", "--name-only", "--diff-filter=U", "--relative"]);
				paths = unmerged.stdout.split("\n").filter(Boolean);
			}
			if (paths.length === 0) {
				ctx.ui.notify("Nenhum arquivo em conflito", "info");
				return;
			}
			const sections: string[] = [];
			for (const path of paths) {
				try {
					sections.push(formatConflicts(path, findConflicts(await readFile(resolve(ctx.cwd, path), "utf8"))));
				} catch (error) {
					sections.push(`${path}: ${(error as Error).message}`);
				}
			}
			nycode.sendMessage({ customType: "conflicts", content: sections.join("\n\n"), display: true });
		},
	});
}

/** `git status --porcelain=v1 -z`: path -> two-letter status; for a rename, the new path. */
export function parsePorcelain(output: string): Map<string, string> {
	const files = new Map<string, string>();
	const fields = output.split("\0");
	for (let i = 0; i < fields.length; i++) {
		const field = fields[i];
		if (field.length < 4) continue;
		const code = field.slice(0, 2);
		files.set(field.slice(3), code);
		// A rename or copy is followed by its source path, which is not a separate change.
		if (code.includes("R") || code.includes("C")) i++;
	}
	return files;
}
