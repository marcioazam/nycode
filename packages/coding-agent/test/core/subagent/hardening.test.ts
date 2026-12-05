import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { abortRecoveryInput } from "../../../src/core/subagent/abort-recovery.ts";
import { createScratch, sweepScratch } from "../../../src/core/subagent/scratch.ts";
import { changedFiles, surfaceRefusal } from "../../../src/core/subagent/surfaces.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-sub-hard-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("Subagent hardening (U01-RA-014..015)", () => {
	it("U01-RA-014: surfaceRefusal rejects parent-traversal paths even for basename globs and changedFiles parses git renames cleanly", () => {
		const cwd = join(root, "repo");
		mkdirSync(cwd, { recursive: true });

		// matchBase must never match a path escaping cwd via ..
		const refusal = surfaceRefusal("edit", "../../outside.ts", cwd, ["*.ts"]);
		expect(refusal).toBeDefined();
		expect(surfaceRefusal("edit", "src/inside.ts", cwd, ["*.ts"])).toBeUndefined();

		// git status --porcelain -z emits two NUL-separated records for staged renames
		const gitEnv = {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "t@example.com",
		};
		execFileSync("git", ["init", "-b", "main"], { cwd, env: gitEnv });
		writeFileSync(join(cwd, "old-name.txt"), "same content\n", "utf8");
		execFileSync("git", ["add", "."], { cwd, env: gitEnv });
		execFileSync("git", ["commit", "-m", "init"], { cwd, env: gitEnv });
		execFileSync("git", ["mv", "old-name.txt", "new-name.txt"], { cwd, env: gitEnv });

		const files = changedFiles(cwd);
		expect(files.has("new-name.txt")).toBe(true);
		// Must not contain a corrupted 3-char-sliced old path like "-name.txt"
		expect(files.has("-name.txt")).toBe(false);
		expect([...files]).toEqual(["new-name.txt"]);
	});

	it("U01-RA-015: createScratch refuses symlink scratch root, sweepScratch ignores symlink entries, and abortRecoveryInput guards missing last message", () => {
		// Symlinked nycode-scratch root must be refused
		const outside = join(root, "outside");
		mkdirSync(outside, { recursive: true });
		symlinkSync(outside, join(root, "nycode-scratch"));
		expect(() => createScratch(root, process.pid)).toThrow(/real directory|symlink/i);
		rmSync(join(root, "nycode-scratch"), { force: true });

		// Symlinked entry inside nycode-scratch must not be followed or deleted by sweepScratch
		const lease = createScratch(root, process.pid);
		const victimDir = join(root, "victim-dir");
		mkdirSync(victimDir, { recursive: true });
		writeFileSync(
			join(victimDir, "manifest.json"),
			JSON.stringify({ pid: 999_999, processStartToken: "dead" }),
			"utf8",
		);
		const linkEntry = join(root, "nycode-scratch", "999999-link");
		symlinkSync(victimDir, linkEntry);

		const removed = sweepScratch(root, () => false);
		expect(removed).not.toContain(linkEntry);
		expect(existsSync(victimDir)).toBe(true);
		rmSync(lease.dir, { recursive: true, force: true });

		// When `last` is not in `messages`, prior toolResults must not be miscounted as answering `last`'s toolCall
		const priorMessages = [
			{ role: "toolResult", content: [] },
			{ role: "toolResult", content: [] },
		];
		const detachedLast = { role: "assistant", content: [{ type: "toolCall" }] };
		const input = abortRecoveryInput(priorMessages, detachedLast, 0);
		expect(input.hasOpenToolCalls).toBe(true);
	});
});
