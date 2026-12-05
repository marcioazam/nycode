import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

function run(cwd, args, env = process.env, input = "") {
	return spawnSync(args[0], args.slice(1), { cwd, env, input, encoding: "utf8" });
}

test("pre-commit hook still runs every gate when a child reads stdin", () => {
	const repo = mkdtempSync(join(tmpdir(), "pre-commit-stdin-"));
	try {
		run(repo, ["git", "init", "-q"]);
		mkdirSync(join(repo, "scripts/harness/repo"), { recursive: true });
		mkdirSync(join(repo, "scripts/checks"), { recursive: true });
		mkdirSync(join(repo, ".husky"));
		for (const file of [".husky/pre-commit", "scripts/harness/repo/pre-commit.sh"]) {
			copyFileSync(join(root, file), join(repo, file));
		}
		writeFileSync(join(repo, "scripts/checks/check-lockfile-commit.mjs"), "");
		writeFileSync(join(repo, "scripts/check-leaks.sh"), "cat >/dev/null\n");
		writeFileSync(join(repo, "a.txt"), "x\n");
		run(repo, ["git", "add", "a.txt", "scripts", ".husky"]);

		// Stub node and npm: both drain stdin, as a misbehaving child would.
		const bin = join(repo, "bin");
		mkdirSync(bin);
		for (const name of ["node", "npm"]) {
			writeFileSync(join(bin, name), `#!/bin/sh\ncat >/dev/null\necho "${name} $*" >> "${repo}/calls.log"\n`);
			chmodSync(join(bin, name), 0o755);
		}
		const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
		const result = run(repo, ["sh", ".husky/pre-commit"], env, "stdin payload\n");

		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /All pre-commit checks passed\./);
		assert.match(readFileSync(join(repo, "calls.log"), "utf8"), /npm run check/);
	} finally {
		rmSync(repo, { recursive: true });
	}
});
