import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-lockfile-commit.mjs", import.meta.url));

function makeBaseLockfile() {
	return {
		name: "monorepo",
		lockfileVersion: 3,
		packages: {
			"": { name: "monorepo", workspaces: ["packages/*"] },
			"packages/ai": {
				name: "@nycode/ai",
				version: "0.1.0",
				license: "MIT",
				dependencies: {
					"@nycode/schema": "0.1.0",
				},
			},
			"packages/schema": {
				name: "@nycode/schema",
				version: "0.1.0",
				license: "MIT",
			},
			"node_modules/lodash": {
				version: "4.17.21",
				resolved: "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz",
				integrity: "sha512-test",
			},
		},
	};
}

async function runLockfileCheck(t, beforeLock, afterLock, extraEnv = {}) {
	const root = await mkdtemp(join(tmpdir(), "nycode-lockfile-gate-"));
	t.after(() => rm(root, { recursive: true, force: true }));

	const env = {
		...process.env,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
		NYCODE_ALLOW_LOCKFILE_CHANGE: "",
		...extraEnv,
	};
	const git = (args) => execFileSync("git", args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });

	git(["init", "--quiet"]);
	await writeFile(join(root, "package-lock.json"), `${JSON.stringify(beforeLock, null, 2)}\n`);
	git(["add", "package-lock.json"]);
	git(["commit", "--quiet", "-m", "initial"]);

	await writeFile(join(root, "package-lock.json"), `${JSON.stringify(afterLock, null, 2)}\n`);
	git(["add", "package-lock.json"]);

	return spawnSync(process.execPath, [script], { cwd: root, env, encoding: "utf8" });
}

test("rejects adding an already-resolved external dependency to a workspace entry (S09R1-005)", async (t) => {
	const before = makeBaseLockfile();
	const after = structuredClone(before);
	after.packages["packages/ai"].dependencies.lodash = "4.17.21";

	const result = await runLockfileCheck(t, before, after);
	assert.equal(result.status, 1, `expected exit 1, got ${result.status}\nstderr: ${result.stderr}`);
	assert.match(result.stderr, /NYCODE_ALLOW_LOCKFILE_CHANGE=1/);
});

test("rejects external optionalDependencies, peerDependencies, and devDependencies changes in workspace entries (S09R1-005)", async (t) => {
	for (const section of ["optionalDependencies", "peerDependencies", "devDependencies"]) {
		const before = makeBaseLockfile();
		const after = structuredClone(before);
		after.packages["packages/ai"][section] = { lodash: "4.17.21" };

		const result = await runLockfileCheck(t, before, after);
		assert.equal(result.status, 1, `expected exit 1 for ${section}, got ${result.status}\nstderr: ${result.stderr}`);
	}
});

test("rejects nested node_modules changes under packages/ (S09R1-005)", async (t) => {
	const before = makeBaseLockfile();
	const after = structuredClone(before);
	after.packages["packages/ai/node_modules/nested-pkg"] = {
		version: "1.0.0",
		resolved: "https://registry.npmjs.org/nested-pkg/-/nested-pkg-1.0.0.tgz",
	};

	const result = await runLockfileCheck(t, before, after);
	assert.equal(result.status, 1, `expected exit 1, got ${result.status}\nstderr: ${result.stderr}`);
});

test("allows workspace-only metadata and first-party workspace dependency version bumps (S09R1-005)", async (t) => {
	const before = makeBaseLockfile();
	const after = structuredClone(before);
	after.packages["packages/ai"].version = "0.2.0";
	after.packages["packages/ai"].dependencies["@nycode/schema"] = "0.2.0";
	after.packages["packages/schema"].version = "0.2.0";

	const result = await runLockfileCheck(t, before, after);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stderr, /only updates workspace package metadata; allowing commit/);
});

test("allows external dependency changes when NYCODE_ALLOW_LOCKFILE_CHANGE=1 is set", async (t) => {
	const before = makeBaseLockfile();
	const after = structuredClone(before);
	after.packages["packages/ai"].dependencies.lodash = "4.17.21";

	const result = await runLockfileCheck(t, before, after, { NYCODE_ALLOW_LOCKFILE_CHANGE: "1" });
	assert.equal(result.status, 0, result.stderr);
});
