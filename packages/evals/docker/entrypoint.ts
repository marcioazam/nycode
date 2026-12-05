import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lchownSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseId } from "../src/input-validation.ts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const variant = process.env.NYCODE_EVAL_VARIANT;

function assertDirectoryEntries(path: string, expectedEntries: readonly string[]): void {
	const actual = readdirSync(path).sort();
	const expected = [...expectedEntries].sort();
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(`Unexpected eval image contents in ${path}: ${actual.join(", ")}`);
	}
}

/**
 * Fails when an internal dependency other than coding-agent ships documentation or source the model could read.
 * install-runtime.mjs removes them at build time; this re-checks the image at startup.
 */
export function assertInternalDependenciesHideDocumentation(internalScope: string, codingAgentDir: string): void {
	for (const packageName of readdirSync(internalScope)) {
		const packageDirectory = join(internalScope, packageName);
		if (packageDirectory === codingAgentDir) continue;
		for (const entry of readdirSync(packageDirectory, { withFileTypes: true })) {
			if (
				(entry.isDirectory() && ["docs", "examples", "src", "test", "tests"].includes(entry.name)) ||
				(entry.isFile() && /^(?:readme|changelog)(?:\..+)?$/i.test(entry.name))
			) {
				throw new Error(`Internal dependency documentation is model-visible: ${packageName}/${entry.name}`);
			}
		}
	}
}

function assertWorkspace(): void {
	assertDirectoryEntries("/repo", ["node_modules", "package.json", "packages", "vitest.base.ts"]);
	assertDirectoryEntries("/repo/packages", ["evals"]);
	assertDirectoryEntries("/repo/packages/evals", ["docker", "evals", "package.json", "src", "vitest.evals.config.ts"]);
	const codingAgentDir = "/repo/node_modules/@nycode/coding-agent";
	for (const name of ["package.json", "dist/index.js"]) {
		if (!existsSync(join(codingAgentDir, name))) throw new Error(`Installed coding-agent is missing ${name}.`);
	}
	assertInternalDependenciesHideDocumentation("/repo/node_modules/@nycode", codingAgentDir);
	if (variant === "without_docs") {
		for (const name of ["README.md", "CHANGELOG.md", "docs", "examples"]) {
			if (existsSync(join(codingAgentDir, name))) throw new Error(`without_docs contains coding-agent ${name}.`);
		}
		return;
	}
	if (variant !== "with_docs") throw new Error("Eval image has no valid NYCODE_EVAL_VARIANT.");
	for (const path of [
		join(codingAgentDir, "README.md"),
		join(codingAgentDir, "CHANGELOG.md"),
		join(codingAgentDir, "docs/models.md"),
		join(codingAgentDir, "examples/README.md"),
	]) {
		if (!existsSync(path) || readFileSync(path).length === 0) throw new Error(`Missing documentation: ${path}`);
	}
}

/** Re-owns a tree the sandbox user wrote to: `lchown`, so a link it planted is re-owned itself, never its target. */
export function chownTree(path: string, uid: number, gid: number): void {
	if (lstatSync(path).isDirectory()) {
		for (const entry of readdirSync(path)) chownTree(join(path, entry), uid, gid);
	}
	lchownSync(path, uid, gid);
}

function assertRootOnly(path: string): void {
	const stats = statSync(path);
	if (stats.uid !== 0 || (stats.mode & 0o077) !== 0) {
		throw new Error(`Evaluator source must be readable only by root: ${path}`);
	}
}

function assertSandboxCannotRead(path: string, sandboxUid: number, sandboxGid: number): void {
	const method = statSync(path).isDirectory() ? "readdirSync" : "readFileSync";
	const probe = spawnSync(process.execPath, ["--eval", `require("node:fs").${method}(${JSON.stringify(path)})`], {
		uid: sandboxUid,
		gid: sandboxGid,
		stdio: "ignore",
	});
	if (probe.status === 0) throw new Error(`The model-facing user can read evaluator source: ${path}`);
}

function runEntrypoint(): void {
	const sandboxUid = parseId("NYCODE_EVAL_SANDBOX_UID");
	const sandboxGid = parseId("NYCODE_EVAL_SANDBOX_GID");

	assertWorkspace();
	const evalRoot = "/repo/packages/evals/evals";
	for (const path of [
		evalRoot,
		"/repo/packages/evals/src",
		"/repo/packages/evals/docker",
		"/repo/packages/evals/vitest.evals.config.ts",
		"/repo/vitest.base.ts",
	]) {
		assertRootOnly(path);
		assertSandboxCannotRead(path, sandboxUid, sandboxGid);
	}
	const codingAgentEntry = fileURLToPath(import.meta.resolve("@nycode/coding-agent"));
	if (codingAgentEntry !== "/repo/node_modules/@nycode/coding-agent/dist/index.js") {
		throw new Error(`Eval does not resolve nycode-coding-agent from dist: ${codingAgentEntry}`);
	}

	const agentDir = "/tmp/nycode-eval-host-agent";
	mkdirSync(agentDir, { recursive: true });
	const authSource = "/run/nycode-eval-secrets/auth.json";
	if (existsSync(authSource)) copyFileSync(authSource, join(agentDir, "auth.json"));
	chownTree(agentDir, sandboxUid, sandboxGid);
	chownTree("/artifacts", sandboxUid, sandboxGid);
	process.env.HOME = "/tmp/nycode-eval-bootstrap";
	process.env.USERPROFILE = process.env.HOME;
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	process.env.NYCODE_EVAL_CONTAINER = "1";
	process.umask(0o022);

	const require = createRequire(import.meta.url);
	const vitestCli = resolve(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
	const inputArgs = process.argv.slice(2);
	const discover = inputArgs.includes("--discover");
	const vitestArgs = inputArgs.filter((argument) => argument !== "--discover");
	const evalFiles = vitestArgs.filter((argument) => argument.endsWith(".eval.ts"));
	if (evalFiles.length === 0) throw new Error("The container runner requires an explicit eval file.");

	for (const evalFile of evalFiles) {
		assertRootOnly(evalFile);
		assertSandboxCannotRead(evalFile, sandboxUid, sandboxGid);
	}

	const commandArgs = discover
		? [
				vitestCli,
				"list",
				"--config",
				"vitest.evals.config.ts",
				...vitestArgs,
				"--json=/artifacts/discovered-tests.json",
			]
		: [
				vitestCli,
				"run",
				"--config",
				"vitest.evals.config.ts",
				...vitestArgs,
				"--reporter=vitest-evals/reporter",
				"--reporter=json",
				"--outputFile=/artifacts/vitest.json",
			];
	const result = spawnSync(process.execPath, commandArgs, { cwd: packageRoot, stdio: "inherit", env: process.env });
	if (result.error) throw result.error;

	const artifactUid = process.env.NYCODE_EVAL_ARTIFACT_UID;
	const artifactGid = process.env.NYCODE_EVAL_ARTIFACT_GID;
	if (artifactUid !== undefined && artifactGid !== undefined) {
		chownTree(
			"/artifacts",
			parseId("NYCODE_EVAL_ARTIFACT_UID", { allowZero: true }),
			parseId("NYCODE_EVAL_ARTIFACT_GID", { allowZero: true }),
		);
	}
	process.exit(result.status ?? 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runEntrypoint();
}
