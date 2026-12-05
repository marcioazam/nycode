import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const BUILD_BINARIES_SCRIPT = fileURLToPath(new URL("../build-binaries.sh", import.meta.url));
const OUT_MARKER = ".nycode-binaries-out";

function makeFakeBunDir(root) {
	const binDir = join(root, "bin");
	mkdirSync(binDir, { recursive: true });
	const bunPath = join(binDir, "bun");
	writeFileSync(bunPath, "#!/usr/bin/env bash\nexit 42\n");
	chmodSync(bunPath, 0o755);
	return binDir;
}

test("build-binaries.sh refuses to delete a non-empty --out directory without the build marker", (t) => {
	const root = mkdtempSync(join(tmpdir(), "nycode-build-binaries-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const binDir = makeFakeBunDir(root);
	const outDir = join(root, "user-files");
	mkdirSync(outDir);
	const keepFile = join(outDir, "important.txt");
	writeFileSync(keepFile, "do not delete\n");

	const result = spawnSync(
		"bash",
		[BUILD_BINARIES_SCRIPT, "--skip-install", "--skip-build", "--platform", "linux-x64", "--out", outDir],
		{
			encoding: "utf8",
			env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH}` },
		},
	);

	assert.equal(result.status, 1, `expected refusal exit 1, got ${result.status}\n${result.stdout}\n${result.stderr}`);
	assert.equal(existsSync(keepFile), true, "non-build file must not be deleted");
	assert.equal(readFileSync(keepFile, "utf8"), "do not delete\n");
	assert.match(result.stderr, new RegExp(OUT_MARKER));
});

test("build-binaries.sh refuses a symlink --out target", (t) => {
	const root = mkdtempSync(join(tmpdir(), "nycode-build-binaries-link-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const binDir = makeFakeBunDir(root);
	const realDir = join(root, "real");
	mkdirSync(realDir);
	writeFileSync(join(realDir, OUT_MARKER), "");
	const linkDir = join(root, "link-out");
	symlinkSync(realDir, linkDir);

	const result = spawnSync(
		"bash",
		[BUILD_BINARIES_SCRIPT, "--skip-install", "--skip-build", "--platform", "linux-x64", "--out", linkDir],
		{
			encoding: "utf8",
			env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH}` },
		},
	);

	assert.equal(result.status, 1, `expected refusal exit 1, got ${result.status}`);
	assert.equal(lstatSync(linkDir).isSymbolicLink(), true);
	assert.equal(existsSync(join(realDir, OUT_MARKER)), true);
});

test("build-binaries.sh cleans and re-marks an existing --out directory that carries the build marker", (t) => {
	const root = mkdtempSync(join(tmpdir(), "nycode-build-binaries-marked-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const binDir = makeFakeBunDir(root);
	const outDir = join(root, "marked-out");
	mkdirSync(outDir);
	writeFileSync(join(outDir, OUT_MARKER), "");
	writeFileSync(join(outDir, "stale.txt"), "old build artifact\n");

	const result = spawnSync(
		"bash",
		[BUILD_BINARIES_SCRIPT, "--skip-install", "--skip-build", "--platform", "linux-x64", "--out", outDir],
		{
			encoding: "utf8",
			env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH}` },
		},
	);

	assert.equal(result.status, 42, `expected fake bun exit 42, got ${result.status}\n${result.stdout}\n${result.stderr}`);
	assert.equal(existsSync(join(outDir, "stale.txt")), false, "stale artifact should be cleaned");
	assert.equal(existsSync(join(outDir, OUT_MARKER)), true, "marker should be recreated");
});
