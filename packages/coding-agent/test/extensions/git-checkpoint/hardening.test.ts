import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import type { ExecOptions } from "../../../src/core/extensions/types.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import {
	type GitRunner,
	removeShellCreated,
	ShellChanges,
	shellFingerprint,
	statusPaths,
} from "../../../src/extensions/git-checkpoint/bash-changes.ts";
import * as ckpt from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import { ShadowRepo } from "../../../src/extensions/git-checkpoint/shadow.ts";
import { choice, real, tmp } from "./rewind/real-session.ts";

const YES = "Sim, restaurar os arquivos";
const SHA = "a".repeat(40);

// Regression (S02R0-006): steering/follow-up user messages delivered mid-run (without a new
// agent_start/before_agent_start) must still capture a pre-turn snapshot for /rewind.
test("S02R0-006: mid-run follow-up/steering captures a snapshot and supports /rewind", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	writeFileSync(join(s.work, "b.txt"), "b-orig");

	s.user("u1", "prompt inicial");
	await s.fire("before_agent_start");
	await s.fire("agent_start");
	await s.fire("turn_start");
	await s.fire("message_start", { message: { role: "user", content: "prompt inicial" } });
	await s.edit("a.txt", "a2");
	await s.fire("turn_end");
	assert.equal(s.appended.length, 1);

	await s.fire("turn_start");
	await s.fire("message_start", { message: { role: "user", content: "follow-up" } });
	s.user("u2", "follow-up");
	await s.edit("a.txt", "a3");
	await s.edit("b.txt", "b-new");
	await s.fire("turn_end");
	assert.equal(s.appended.length, 2);
	assert.equal(s.appended[1]?.data.entryId, "u2");

	await s.doRewind(0, choice("code"));
	assert.equal(s.read("a.txt"), "a2");
	assert.equal(s.read("b.txt"), "b-orig");

	await s.doRewind(1, choice("code"));
	assert.equal(s.read("a.txt"), "a1");
	assert.equal(s.read("b.txt"), "b-orig");
});

// Regression (S02R0-006): session_before_fork must restore baselines of files first edited
// after the target checkpoint, matching /rewind and session_before_tree.
test("S02R0-006: session_before_fork restores baselines of files first edited after the checkpoint", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	writeFileSync(join(s.work, "b.txt"), "b-orig");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	await s.run("u2", async () => {
		await s.edit("b.txt", "b-new");
		await s.edit("a.txt", "a3");
	});
	s.answers.push(YES);
	await s.fire("session_before_fork", { entryId: "u1" });
	assert.equal(s.read("a.txt"), "a1");
	assert.equal(s.read("b.txt"), "b-orig");
	assert.deepEqual(s.notes.at(-1), ["Código restaurado para este ponto", "info"]);

	const e = await real();
	writeFileSync(join(e.work, "b.txt"), "b-orig");
	await e.run("u1");
	await e.run("u2", async () => {
		await e.edit("b.txt", "b-new");
	});
	e.answers.push(YES);
	await e.fire("session_before_fork", { entryId: "u1" });
	assert.equal(e.read("b.txt"), "b-orig");
	assert.deepEqual(e.notes.at(-1), ["Código restaurado para este ponto", "info"]);
});

test("S02R2-11: firstAdditions does not mistake a \x01-prefixed filename for a commit header", () => {
	const repo = mkdtempSync(join(tmp, "s02r2-11-"));
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
	git("init", "-q");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	const fakeShort = "\x01deadbeef baseline";
	const fakeFull = `\x01${"a".repeat(40)} baseline`;
	writeFileSync(join(repo, fakeShort), "1");
	writeFileSync(join(repo, fakeFull), "2");
	writeFileSync(join(repo, "normal.txt"), "3");
	git("add", "--all");
	git("commit", "-q", "-m", "checkpoint");
	const realSha = git("rev-parse", "HEAD").trim();

	const log = git(...ckpt.ADDED_FILES_LOG);
	const map = ckpt.firstAdditions(log, new Set());
	assert.deepEqual(map.get(fakeShort), { sha: realSha, baseline: false });
	assert.deepEqual(map.get(fakeFull), { sha: realSha, baseline: false });
	assert.deepEqual(map.get("normal.txt"), { sha: realSha, baseline: false });
});

describe("EXT28 hardening regressions", () => {
	test("U02-EXT28-001: isUnsafeCheckpointTarget, removalBlocker, storedCheckpoints and removeShellCreated reject path traversal", async () => {
		const outer = mkdtempSync(join(tmp, "traversal-"));
		const work = join(outer, "work");
		mkdirSync(work);
		const victim = join(outer, "outside.txt");
		writeFileSync(victim, "precious");
		const victimStamp = ckpt.fileStamp(victim);

		for (const bad of [
			"../outside.txt",
			"sub/../../outside.txt",
			"/etc/passwd",
			"a\\b.txt",
			"a\0b.txt",
			".",
			"..",
			"",
		]) {
			expect(ckpt.isUnsafeCheckpointTarget(work, bad)).toBe("caminho fora da árvore de trabalho");
		}
		expect(ckpt.removalBlocker(work, "../outside.txt", victimStamp)).toBe("caminho fora da árvore de trabalho");

		const sessionManager = SessionManager.inMemory(work);
		sessionManager.appendCustomEntry(ckpt.CUSTOM_TYPE, {
			entryId: "u1",
			ref: SHA,
			prompt: "p",
			createdAt: new Date().toISOString(),
			shellCreated: ["../outside.txt", "safe.txt"],
			shellStamps: { "../outside.txt": victimStamp, "safe.txt": "f:100644:1:1" },
		});
		sessionManager.appendCustomEntry(ckpt.CUSTOM_TYPE, {
			entryId: 123,
			ref: SHA,
			prompt: "bad",
			createdAt: "",
		});
		const loaded = ckpt.storedCheckpoints({ sessionManager });
		expect(loaded).toHaveLength(1);
		expect(loaded[0]?.shellCreated).toEqual(["safe.txt"]);
		expect(loaded[0]?.shellStamps).toEqual({ "safe.txt": "f:100644:1:1" });

		const notify = vi.fn();
		const select = vi.fn(async () => ckpt.YES_REMOVE_FILES);
		await removeShellCreated({ hasUI: true, ui: { select, notify } }, work, ["../outside.txt"], {
			"../outside.txt": victimStamp,
		});
		expect(existsSync(victim)).toBe(true);
		expect(readFileSync(victim, "utf8")).toBe("precious");
		expect(select).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("../outside.txt"), "warning");
	});

	test("U02-EXT28-002: legitimate ..-prefixed filenames (such as ..env) are not rejected as path traversal", async () => {
		const repo = mkdtempSync(join(tmp, "dotdot-"));
		const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
		git("init", "-q", "-b", "main");
		const dotdot = join(repo, "..env");
		writeFileSync(dotdot, "SECRET=1");

		const shadow = new ShadowRepo({
			exec: async () => ({ code: 0, stdout: "", stderr: "", killed: false, truncated: false }),
		});
		shadow.workTree = repo;

		expect(shadow.workTreePath(dotdot)).toBe("..env");
		expect(shadow.throughSymlinks(dotdot)).toBe(dotdot);
		expect(ckpt.isUnsafeCheckpointTarget(repo, "..env", dotdot)).toBeUndefined();

		const runner: GitRunner = async (args, cwd) => ({
			code: 0,
			stdout: execFileSync("git", args, { cwd, encoding: "utf8" }),
		});
		const fp = await shellFingerprint(runner, repo, repo);
		expect(fp.has("..env")).toBe(true);
	});

	test("U02-EXT28-003: conversation-only /rewind does not snapshot shellCreated files into /redo", async () => {
		const s = await real({ settings: { experimental: { checkpointShellChanges: true } } });
		const created = join(s.work, "created.txt");
		await s.run("u1", async () => {
			await s.fire("tool_call", { toolName: "bash", toolCallId: "b1", input: { command: "touch created.txt" } });
			writeFileSync(created, "v1");
			await s.fire("tool_result", { toolName: "bash", toolCallId: "b1" });
		});

		await s.doRewind(0, choice("conversation"));
		expect(readFileSync(created, "utf8")).toBe("v1");

		writeFileSync(created, "user-edited-after-conversation-rewind");
		await s.commands.get("redo").handler("", s.ctx);
		expect(readFileSync(created, "utf8")).toBe("user-edited-after-conversation-rewind");
	});

	test("U02-EXT28-004: keepManualEdits warns when git checkout fails while reapplying manual edits", async () => {
		let checkouts = 0;
		const s = await real({
			fail: (args) => {
				if (args.includes("checkout")) {
					checkouts++;
					if (checkouts === 2) return { code: 1, stderr: "checkout failed on manual edit" };
				}
				return undefined;
			},
		});
		writeFileSync(join(s.work, "a.txt"), "a0");
		writeFileSync(join(s.work, "b.txt"), "b0");
		await s.run("u1", async () => {
			await s.edit("a.txt", "a1");
			await s.edit("b.txt", "b1");
		});
		await s.fire("agent_end");
		writeFileSync(join(s.work, "b.txt"), "b-manual");
		await s.run("u2", async () => {
			await s.edit("a.txt", "a2");
		});
		await s.fire("agent_end");

		s.ctx.ui.select = async (title: string, options: string[]) => {
			if (title === "Voltar para:") return options[options.length - 1];
			if (title.startsWith("Voltar para “")) return choice("code");
			return ckpt.KEEP_MANUAL_EDITS;
		};
		s.ctx.navigateTree = async () => ({ cancelled: false });
		await s.commands.get("rewind").handler("", s.ctx);

		expect(s.notes.some(([msg, level]) => level === "warning" && msg.includes("edições manuais"))).toBe(true);
	});

	test("U02-EXT28-005: statusPaths ignores truncated/malformed porcelain v2 records and hashDirty falls back per file", async () => {
		const malformedAndValid = [
			"?",
			"? ",
			"1 M.",
			"2 R",
			"? ok.txt",
			"2 R. N... 100644 100644 100644 h1 h2 R100 new.txt",
			"orig.txt",
			"u UU",
			"",
		].join("\0");
		expect(statusPaths(malformedAndValid)).toEqual(["ok.txt", "new.txt", "orig.txt"]);

		const repo = mkdtempSync(join(tmp, "hash-fallback-"));
		const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
		git("init", "-q", "-b", "main");
		writeFileSync(join(repo, "keep.txt"), "before-bash");
		writeFileSync(join(repo, "vanish.txt"), "transient");

		const hashCalls: string[][] = [];
		const shadow = new ShadowRepo({
			exec: async (_cmd: string, args: string[], o?: ExecOptions) => {
				if (args.includes("hash-object")) {
					hashCalls.push(args);
					const dd = args.indexOf("--");
					const files = dd >= 0 ? args.slice(dd + 1) : [];
					if (files.length > 1) {
						return {
							code: 128,
							stdout: "",
							stderr: "fatal: cannot open vanish.txt",
							killed: false,
							truncated: false,
						};
					}
					if (files[0] === "vanish.txt") {
						return {
							code: 128,
							stdout: "",
							stderr: "fatal: cannot open vanish.txt",
							killed: false,
							truncated: false,
						};
					}
					return { code: 0, stdout: `${"b".repeat(40)}\n`, stderr: "", killed: false, truncated: false };
				}
				if (args.includes("rev-parse") && args.includes("--show-toplevel")) {
					return { code: 0, stdout: `${repo}\n`, stderr: "", killed: false, truncated: false };
				}
				if (args.includes("status")) {
					return {
						code: 0,
						stdout: execFileSync("git", args, { cwd: o?.cwd ?? repo, encoding: "utf8" }),
						stderr: "",
						killed: false,
						truncated: false,
					};
				}
				return { code: 0, stdout: `${"c".repeat(40)}\n`, stderr: "", killed: false, truncated: false };
			},
		});
		shadow.workTree = repo;
		shadow.shadowDir = join(repo, ".shadow");
		shadow.runRef = `${ckpt.CHECKPOINT_REF_PREFIX}/test-1`;

		const shell = new ShellChanges(shadow);
		await shell.before("call-1", repo);
		// Batch failed, then per-file fallback hashed keep.txt individually.
		expect(hashCalls.length).toBeGreaterThanOrEqual(3);
	});

	test("U02-EXT28-006: pruneCheckpointRepos does not follow symlinks outside the root", () => {
		const root = mkdtempSync(join(tmp, "prune-root-"));
		const outside = mkdtempSync(join(tmp, "prune-outside-"));
		writeFileSync(join(outside, "keep.txt"), "stay");
		const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
		utimesSync(outside, old, old);
		symlinkSync(outside, join(root, "linked-shadow"));

		ckpt.pruneCheckpointRepos(root, 30);
		expect(existsSync(join(outside, "keep.txt"))).toBe(true);
	});

	test("U02-EXT28-007: /redo skips paths replaced with symlinks or hard links after /rewind", async () => {
		const s = await real();
		const outsideDir = mkdtempSync(join(tmp, "redo-outside-"));
		const outsideSymTarget = join(outsideDir, "a.txt");
		const outsideHardTarget = join(outsideDir, "hard.txt");
		writeFileSync(outsideSymTarget, "outside-sym-intact");
		writeFileSync(outsideHardTarget, "outside-hard-intact");

		mkdirSync(join(s.work, "sub"));
		writeFileSync(join(s.work, "sub/a.txt"), "v1");
		writeFileSync(join(s.work, "hard.txt"), "h1");
		writeFileSync(join(s.work, "safe.txt"), "s1");

		await s.run("u1", async () => {
			await s.edit("sub/a.txt", "v2");
			await s.edit("hard.txt", "h2");
			await s.edit("safe.txt", "s2");
		});

		await s.doRewind(0, choice("code"));
		expect(s.read("sub/a.txt")).toBe("v1");
		expect(s.read("hard.txt")).toBe("h1");
		expect(s.read("safe.txt")).toBe("s1");

		// Replace sub/ with a symlink to outsideDir and hard.txt with a hard link to outsideHardTarget.
		rmSync(join(s.work, "sub"), { recursive: true, force: true });
		symlinkSync(outsideDir, join(s.work, "sub"));
		rmSync(join(s.work, "hard.txt"), { force: true });
		linkSync(outsideHardTarget, join(s.work, "hard.txt"));

		s.notes.length = 0;
		await s.commands.get("redo").handler("", s.ctx);

		expect(readFileSync(outsideSymTarget, "utf8")).toBe("outside-sym-intact");
		expect(readFileSync(outsideHardTarget, "utf8")).toBe("outside-hard-intact");
		expect(s.read("safe.txt")).toBe("s2");
		expect(
			s.notes.some(([msg, level]) => level === "warning" && msg.includes("symlink") && msg.includes("sub/a.txt")),
		).toBe(true);
		expect(
			s.notes.some(([msg, level]) => level === "warning" && msg.includes("hard link") && msg.includes("hard.txt")),
		).toBe(true);
	});
});

describe("EXT28 property tests (git-checkpoint)", () => {
	test("statusPaths never throws and never returns an empty string", () => {
		fc.assert(
			fc.property(fc.string(), (stdout) => {
				const paths = statusPaths(stdout);
				expect(paths.every((p) => p.length > 0)).toBe(true);
			}),
			{ numRuns: 200 },
		);
	});

	test("firstAdditions honors skip and only emits valid hexadecimal SHAs", () => {
		fc.assert(
			fc.property(fc.string(), fc.array(fc.string(), { maxLength: 5 }), (log, skipList) => {
				const skip = new Set(skipList);
				const result = ckpt.firstAdditions(log, skip);
				for (const [file, info] of result) {
					expect(skip.has(file)).toBe(false);
					expect(info.sha).toMatch(/^[0-9a-f]{40,64}$/);
				}
			}),
			{ numRuns: 200 },
		);
	});

	test("parseNumstatSummary returns finite non-negative totals on arbitrary input", () => {
		fc.assert(
			fc.property(fc.string(), (stdout) => {
				const summary = ckpt.parseNumstatSummary(stdout);
				expect(Number.isFinite(summary.insertions)).toBe(true);
				expect(Number.isFinite(summary.deletions)).toBe(true);
				expect(summary.insertions).toBeGreaterThanOrEqual(0);
				expect(summary.deletions).toBeGreaterThanOrEqual(0);
			}),
			{ numRuns: 200 },
		);
	});

	test("isUnsafeCheckpointTarget rejects any path with .. segments, leading slash, backslash, or NUL", () => {
		const work = mkdtempSync(join(tmp, "prop-unsafe-"));
		const seg = fc.string({ minLength: 1, maxLength: 8 }).filter((s) => !s.includes("/") && !s.includes("\0"));
		fc.assert(
			fc.property(
				fc.oneof(
					fc
						.tuple(fc.array(seg, { maxLength: 3 }), fc.array(seg, { maxLength: 3 }))
						.map(([a, b]) => [...a, "..", ...b].join("/")),
					seg.map((s) => `/${s}`),
					fc.tuple(seg, seg).map(([a, b]) => `${a}\\${b}`),
					fc.tuple(seg, seg).map(([a, b]) => `${a}\0${b}`),
				),
				(badRel) => {
					expect(ckpt.isUnsafeCheckpointTarget(work, badRel)).toBeDefined();
				},
			),
			{ numRuns: 200 },
		);
	});

	test("sessionSlug and cwdSlug never contain path separators or empty strings", () => {
		fc.assert(
			fc.property(fc.option(fc.string(), { nil: undefined }), fc.string({ minLength: 1 }), (session, cwd) => {
				const sSlug = ckpt.sessionSlug(session);
				const cSlug = ckpt.cwdSlug(cwd);
				expect(sSlug.length).toBeGreaterThan(0);
				expect(sSlug).not.toMatch(/[/\\]/);
				expect(cSlug.length).toBeGreaterThan(0);
				expect(cSlug).not.toMatch(/[/\\]/);
			}),
			{ numRuns: 150 },
		);
	});
});
