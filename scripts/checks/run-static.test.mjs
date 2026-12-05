import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const RUN_STATIC = join(REPO_ROOT, "scripts/ci/run-static.sh");
const CHANGED_FILES = join(REPO_ROOT, "scripts/ci/changed-files.sh");
const SEAM_FILES = join(REPO_ROOT, "scripts/ci/seams/seam-files.sh");

function git(cwd, args) {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "test",
			GIT_AUTHOR_EMAIL: "test@example.invalid",
			GIT_COMMITTER_NAME: "test",
			GIT_COMMITTER_EMAIL: "test@example.invalid",
		},
	}).trim();
}

function makeFixture(mutmutScript) {
	const root = mkdtempSync(join(tmpdir(), "run-static-test-"));
	const repo = join(root, "repo");
	const fakeBin = join(root, "bin");
	const isolatedTmp = join(root, "tmp");
	const runnerTemp = join(root, "runner-temp");

	mkdirSync(join(repo, "scripts/ci/seams"), { recursive: true });
	mkdirSync(join(repo, "scripts/fork"), { recursive: true });
	mkdirSync(join(repo, "mod"), { recursive: true });
	mkdirSync(fakeBin, { recursive: true });
	mkdirSync(isolatedTmp, { recursive: true });
	mkdirSync(runnerTemp, { recursive: true });

	copyFileSync(RUN_STATIC, join(repo, "scripts/ci/run-static.sh"));
	copyFileSync(CHANGED_FILES, join(repo, "scripts/ci/changed-files.sh"));
	copyFileSync(SEAM_FILES, join(repo, "scripts/ci/seams/seam-files.sh"));
	writeFileSync(join(repo, "scripts/fork/seams.txt"), "# empty seams\n");
	writeFileSync(join(repo, "scripts/ci/mutmut-baseline.json"), "{}\n");

	git(repo, ["init", "-q"]);
	writeFileSync(join(repo, "README.md"), "base\n");
	git(repo, ["add", "."]);
	git(repo, ["commit", "-q", "-m", "base"]);
	const baseSha = git(repo, ["rev-parse", "HEAD"]);

	writeFileSync(join(repo, "mod/a.py"), "def f(x):\n    return x + 1\n");
	writeFileSync(join(repo, "mod/test_a.py"), "from a import f\nassert f(1) == 2\n");
	writeFileSync(join(repo, "mod/b.py"), "def g(x):\n    return x * 2\n");
	writeFileSync(join(repo, "mod/test_b.py"), "from b import g\nassert g(2) == 4\n");
	git(repo, ["add", "."]);
	git(repo, ["commit", "-q", "-m", "add python files"]);

	const fakeMutmut = join(fakeBin, "mutmut");
	writeFileSync(fakeMutmut, mutmutScript);
	chmodSync(fakeMutmut, 0o755);

	return { root, repo, fakeBin, isolatedTmp, runnerTemp, baseSha };
}

test("run-static.sh mutation cleans per-file scratch dirs on all branches", () => {
	const fakeMutmut = `#!/usr/bin/env bash
if [ "$1" = run ]; then
  if grep -q 'only_mutate=mod/a.py' setup.cfg; then
    mkdir -p mutants
    printf '{"killed": 2, "total": 2}\\n' > mutants/mutmut-cicd-stats.json
  else
    mkdir -p mutants
    printf '{"killed": 0, "total": 0}\\n' > mutants/mutmut-cicd-stats.json
  fi
fi
exit 0
`;
	const fx = makeFixture(fakeMutmut);
	try {
		const envWithRunner = {
			...process.env,
			BASE_SHA: fx.baseSha,
			TMPDIR: fx.isolatedTmp,
			RUNNER_TEMP: fx.runnerTemp,
			PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}`,
		};
		const res1 = spawnSync("bash", ["scripts/ci/run-static.sh", "mutation"], {
			cwd: fx.repo,
			env: envWithRunner,
			encoding: "utf8",
		});
		assert.equal(res1.status, 0, res1.stderr || res1.stdout);
		assert.deepEqual(readdirSync(fx.isolatedTmp), [], "scratch dirs leaked in TMPDIR");
		assert.deepEqual(readdirSync(fx.runnerTemp), [], "scratch dirs leaked in RUNNER_TEMP");

		const envWithoutRunner = {
			...process.env,
			BASE_SHA: fx.baseSha,
			TMPDIR: fx.isolatedTmp,
			PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}`,
		};
		delete envWithoutRunner.RUNNER_TEMP;
		const res2 = spawnSync("bash", ["scripts/ci/run-static.sh", "mutation"], {
			cwd: fx.repo,
			env: envWithoutRunner,
			encoding: "utf8",
		});
		assert.equal(res2.status, 0, res2.stderr || res2.stdout);
		assert.deepEqual(readdirSync(fx.isolatedTmp), [], "temp/scratch dirs leaked in TMPDIR without RUNNER_TEMP");
	} finally {
		rmSync(fx.root, { recursive: true, force: true });
	}
});

test("run-static.sh fails when the changed-file list cannot be computed", () => {
	const fx = makeFixture("#!/usr/bin/env bash\nexit 0\n");
	try {
		const res = spawnSync("bash", ["scripts/ci/run-static.sh", "mutation"], {
			cwd: fx.repo,
			env: {
				...process.env,
				BASE_SHA: "1234567890abcdef1234567890abcdef12345678",
				TMPDIR: fx.isolatedTmp,
				RUNNER_TEMP: fx.runnerTemp,
				PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}`,
			},
			encoding: "utf8",
		});
		assert.notEqual(res.status, 0, res.stdout);
		assert.match(res.stdout, /changed-files failed/);
	} finally {
		rmSync(fx.root, { recursive: true, force: true });
	}
});

test("run-static.sh mutation cleans scratch dirs on not-measured early exit", () => {
	const fakeMutmut = `#!/usr/bin/env bash
echo "Stopping early"
exit 0
`;
	const fx = makeFixture(fakeMutmut);
	try {
		const env = {
			...process.env,
			BASE_SHA: fx.baseSha,
			TMPDIR: fx.isolatedTmp,
			RUNNER_TEMP: fx.runnerTemp,
			PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}`,
		};
		const res = spawnSync("bash", ["scripts/ci/run-static.sh", "mutation"], {
			cwd: fx.repo,
			env,
			encoding: "utf8",
		});
		assert.equal(res.status, 0, res.stderr || res.stdout);
		assert.deepEqual(readdirSync(fx.isolatedTmp), [], "scratch dirs leaked in TMPDIR on early return");
		assert.deepEqual(readdirSync(fx.runnerTemp), [], "scratch dirs leaked in RUNNER_TEMP on early return");
	} finally {
		rmSync(fx.root, { recursive: true, force: true });
	}
});
