// Audit finding 22: /commit takes only this session's files; /conflicts lists conflict blocks.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execCommand } from "../../../src/core/exec/exec.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { findConflicts, formatConflicts } from "../../../src/extensions/commit/conflicts.ts";
import commitExtension, { parsePorcelain } from "../../../src/extensions/commit/index.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

function repo(): string {
	const dir = mkdtempSync(join(tmpdir(), "commit-ext-"));
	const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	git("config", "commit.gpgsign", "false");
	writeFileSync(join(dir, "mine.ts"), "a\n");
	writeFileSync(join(dir, "theirs.ts"), "b\n");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	return dir;
}

function load(cwd: string) {
	const handlers: Record<string, Handler> = {};
	const commands: Record<string, { handler: (args: string, ctx: unknown) => Promise<void> }> = {};
	const notes: Array<[string, string]> = [];
	const sent: string[] = [];
	commitExtension({
		on: (name: string, fn: Handler) => {
			handlers[name] = fn;
		},
		registerCommand: (name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
			commands[name] = def;
		},
		exec: (command: string, args: string[], options?: { cwd?: string }) =>
			execCommand(command, args, options?.cwd ?? cwd),
		sendMessage: (message: { content: string }) => sent.push(message.content),
	} as unknown as ExtensionAPI);
	const ctx = { cwd, hasUI: false, ui: { notify: (text: string, level: string) => notes.push([text, level]) } };
	const edited = (path: string, toolName = "edit") =>
		handlers.tool_result({ toolName, isError: false, input: { path }, content: [] }, ctx);
	return { commands, notes, sent, ctx, edited };
}

const gitOut = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

describe("/commit", () => {
	it("commits only the files this session edited and leaves the rest untouched", async () => {
		const dir = repo();
		const { commands, notes, ctx, edited } = load(dir);
		writeFileSync(join(dir, "mine.ts"), "a2\n");
		writeFileSync(join(dir, "new.ts"), "n\n");
		writeFileSync(join(dir, "theirs.ts"), "b2\n");
		execFileSync("git", ["add", "theirs.ts"], { cwd: dir }); // someone else's staged work
		edited("mine.ts");
		edited("new.ts");
		await commands.commit.handler("feat: mine", ctx);
		expect(notes.at(-1)?.[1]).toBe("info");
		expect(gitOut(dir, "show", "--name-only", "--format=%s", "HEAD").trim().split("\n")).toEqual([
			"feat: mine",
			"",
			"mine.ts",
			"new.ts",
		]);
		expect(gitOut(dir, "status", "--porcelain")).toBe("M  theirs.ts\n");
	});

	// ohmypi audit review: hashline mode (NYCODE_EDIT_MODE=hashline) edits through edit_lines.
	it("counts files changed with edit_lines, resolving the path as the tools do", async () => {
		const dir = repo();
		const { commands, ctx, edited } = load(dir);
		writeFileSync(join(dir, "mine.ts"), "a2\n");
		edited("@mine.ts", "edit_lines"); // the tools strip a leading @ (file mention)
		await commands.commit.handler("fix: hashline", ctx);
		expect(gitOut(dir, "show", "--name-only", "--format=%s", "HEAD").trim().split("\n")).toEqual([
			"fix: hashline",
			"",
			"mine.ts",
		]);
	});

	// ohmypi audit review: a failed commit must not leave the intent-to-add entries in the index.
	it("undoes git add -N when the commit fails", async () => {
		const dir = repo();
		const { commands, notes, ctx, edited } = load(dir);
		writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		writeFileSync(join(dir, "new.ts"), "n\n");
		edited("new.ts");
		await commands.commit.handler("feat: blocked", ctx);
		expect(notes.at(-1)?.[1]).toBe("error");
		expect(gitOut(dir, "status", "--porcelain")).toBe("?? new.ts\n");
	});

	it("refuses without a message or without session changes", async () => {
		const dir = repo();
		const { commands, notes, ctx, edited } = load(dir);
		await commands.commit.handler("", ctx);
		expect(notes.at(-1)).toEqual(["Uso: /commit <mensagem>", "error"]);
		writeFileSync(join(dir, "theirs.ts"), "b3\n");
		edited("mine.ts"); // edited, then reverted: nothing pending
		await commands.commit.handler("x", ctx);
		expect(notes.at(-1)?.[0]).toContain("nenhum arquivo");
		expect(gitOut(dir, "log", "--oneline").trim().split("\n")).toHaveLength(1);
	});
});

describe("/commit failures", () => {
	it("refuses outside a git repository", async () => {
		const dir = mkdtempSync(join(tmpdir(), "commit-nogit-"));
		const { commands, notes, ctx } = load(dir);
		await commands.commit.handler("msg", ctx);
		expect(notes.at(-1)).toEqual(["/commit: não é um repositório git", "error"]);
	});

	it("reports a failing commit hook and leaves no commit", async () => {
		const dir = repo();
		writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho blocked >&2\nexit 1\n", { mode: 0o755 });
		const { commands, notes, ctx, edited } = load(dir);
		writeFileSync(join(dir, "mine.ts"), "a9\n");
		edited("mine.ts");
		await commands.commit.handler("feat: x", ctx);
		expect(notes.at(-1)?.[0]).toContain("/commit falhou: blocked");
		expect(gitOut(dir, "log", "--oneline").trim().split("\n")).toHaveLength(1);
	});

	it("refuses while a session file is in conflict", async () => {
		const dir = repo();
		const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
		git("checkout", "-q", "-b", "other");
		writeFileSync(join(dir, "mine.ts"), "other\n");
		git("commit", "-qam", "other");
		git("checkout", "-q", "main");
		writeFileSync(join(dir, "mine.ts"), "main\n");
		git("commit", "-qam", "main");
		try {
			git("merge", "other");
		} catch {
			// the conflict is the point
		}
		const { commands, notes, sent, ctx, edited } = load(dir);
		edited("mine.ts");
		await commands.commit.handler("x", ctx);
		expect(notes.at(-1)?.[0]).toContain("há conflito");
		await commands.conflicts.handler("", ctx);
		expect(sent[0]).toContain("mine.ts: 1 conflict(s)");
	});

	it("says when nothing is unmerged and when a path cannot be read", async () => {
		const dir = repo();
		const { commands, notes, sent, ctx } = load(dir);
		await commands.conflicts.handler("", ctx);
		expect(notes.at(-1)).toEqual(["Nenhum arquivo em conflito", "info"]);
		await commands.conflicts.handler("missing.ts", ctx);
		expect(sent[0]).toContain("missing.ts: ENOENT");
	});
});

describe("/conflicts", () => {
	const text = "keep\n<<<<<<< HEAD\nours line\n||||||| base\nbase line\n=======\ntheirs line\n>>>>>>> branch\nend\n";

	it("finds each block with its sides and lines", () => {
		expect(findConflicts(text)).toEqual([
			{ startLine: 2, endLine: 8, ours: ["ours line"], base: ["base line"], theirs: ["theirs line"] },
		]);
		expect(findConflicts("<<<<<<< a\nx\n=======\n")).toEqual([]);
		expect(formatConflicts("f.ts", [])).toBe("f.ts: no conflict markers");
	});

	it("sends the listing of a path into the conversation", async () => {
		const dir = repo();
		writeFileSync(join(dir, "c.ts"), text);
		const { commands, sent, ctx } = load(dir);
		await commands.conflicts.handler("c.ts", ctx);
		expect(sent[0]).toContain("c.ts: 1 conflict(s)\n#1 lines 2-8\n  ours:\n    ours line\n  base:\n    base line");
	});
});

describe("parsePorcelain", () => {
	it("reads codes and skips the source path of a rename", () => {
		expect([...parsePorcelain("R  new.ts\0old.ts\0?? n.ts\0 M m.ts\0")]).toEqual([
			["new.ts", "R "],
			["n.ts", "??"],
			["m.ts", " M"],
		]);
	});
});
