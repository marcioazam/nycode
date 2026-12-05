// The temporary agent dir, project and fake npm (set before and removed after each test) and command drivers shared by the package command tests of this directory.

import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { ENV_AGENT_DIR, PACKAGE_NAME, VERSION } from "../../../src/config.ts";
import type { ResolvedPaths } from "../../../src/core/resources/package-manager/types.ts";
import { handlePackageCommand } from "../../../src/package-manager-cli.ts";
import { allowNetwork } from "../../vitest-environment/allow-network.ts";

export let tempDir: string;

export let agentDir: string;

export let projectDir: string;

export let packageDir: string;

let originalCwd: string;

let originalAgentDir: string | undefined;

let originalNycodePackageDir: string | undefined;

let originalPath: string | undefined;

let originalExitCode: typeof process.exitCode;

export let originalExecPath: string;

export function getNewerPatchVersion(): string {
	const [major = "0", minor = "0", patch = "0"] = VERSION.split(".");
	return `${major}.${minor}.${Number.parseInt(patch, 10) + 1}`;
}

export function prepareManagedInstall(
	targetVersion: string,
	npmExitCode = 0,
	stagedNycodeUsesNode = false,
): { managedRoot: string; npmRecordPath: string } {
	const managedRoot = join(agentDir, "install");
	const activeRelease = join(managedRoot, "releases", VERSION);
	const selfPackageDir = join(activeRelease, "node_modules", ...PACKAGE_NAME.split("/"));
	mkdirSync(selfPackageDir, { recursive: true });
	writeFileSync(join(activeRelease, "active.txt"), "active");
	writeFileSync(join(managedRoot, "current-version"), `${VERSION}\n`);
	writeFileSync(
		join(managedRoot, "managed-install.json"),
		`${JSON.stringify({ kind: "nycode-managed-install", schemaVersion: 1, layout: "releases-v1" })}\n`,
	);

	const binDir = join(tempDir, "managed-bin");
	const fakeNpmPath = join(tempDir, "managed-npm.cjs");
	const npmRecordPath = join(tempDir, "managed-npm-record.json");
	mkdirSync(binDir, { recursive: true });
	writeFileSync(
		fakeNpmPath,
		`const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(npmRecordPath)}, JSON.stringify(args));
if (${npmExitCode} !== 0) process.exit(${npmExitCode});
const binDir = path.join(process.cwd(), "node_modules", ".bin");
fs.mkdirSync(binDir, { recursive: true });
const nycodePath = path.join(binDir, process.platform === "win32" ? "nycode.cmd" : "nycode");
fs.writeFileSync(
nycodePath,
process.platform === "win32"
	? "@echo off\\r\\necho ${targetVersion}\\r\\n"
	: ${stagedNycodeUsesNode}
		? "#!/usr/bin/env node\\nconsole.log('${targetVersion}')\\n"
		: "#!/bin/sh\\nprintf '%s\\n' ${targetVersion}\\n",
);
if (process.platform !== "win32") fs.chmodSync(nycodePath, 0o755);
`,
	);
	const npmPath = join(binDir, process.platform === "win32" ? "npm.cmd" : "npm");
	writeFileSync(
		npmPath,
		process.platform === "win32"
			? `@echo off\r\n"${originalExecPath}" "${fakeNpmPath}" %*\r\n`
			: `#!/bin/sh\nexec "${originalExecPath}" "${fakeNpmPath}" "$@"\n`,
	);
	chmodSync(npmPath, 0o755);

	vi.stubEnv("NYCODE_INSTALLER_API_BASE", "https://example.test/api/installer/releases");
	vi.stubEnv("NYCODE_MANAGED_INSTALL_ROOT", managedRoot);
	process.env.NYCODE_PACKAGE_DIR = selfPackageDir;
	process.env.PATH = `${binDir}${delimiter}${originalPath ?? ""}`;
	return { managedRoot, npmRecordPath };
}

export function mockManagedUpdate(targetVersion: string): void {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url === "https://api.github.com/repos/marcioazam/Nycode/releases/latest") {
				return Response.json({ tag_name: `v${targetVersion}` });
			}
			const releaseUrl = `https://example.test/api/installer/releases/${targetVersion}`;
			if (url === `${releaseUrl}/package.json` || url === `${releaseUrl}/package-lock.json`) {
				return Response.json({});
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}),
	);
}

export async function runPackageCommandDirectly(args: string[]): Promise<void> {
	expect(await handlePackageCommand(args)).toBe(true);
}

export function extensionPaths(
	packageRoot: string,
	source: string,
	scope: "user" | "project",
	names: string[],
): ResolvedPaths {
	return {
		extensions: names.map((name) => ({
			path: join(packageRoot, "extensions", name),
			enabled: true,
			metadata: { source, scope, origin: "package", baseDir: packageRoot },
		})),
		skills: [],
		prompts: [],
		themes: [],
	};
}

beforeEach(() => {
	allowNetwork();
	tempDir = join(tmpdir(), `nycode-package-commands-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	agentDir = join(tempDir, "agent");
	projectDir = join(tempDir, "project");
	packageDir = join(tempDir, "local-package");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	mkdirSync(packageDir, { recursive: true });

	originalCwd = process.cwd();
	originalAgentDir = process.env[ENV_AGENT_DIR];
	originalNycodePackageDir = process.env.NYCODE_PACKAGE_DIR;
	originalPath = process.env.PATH;
	originalExitCode = process.exitCode;
	originalExecPath = process.execPath;
	process.exitCode = undefined;
	vi.spyOn(process, "exit").mockImplementation(((code?: string | number | null) => {
		if (code === undefined || code === null || Number(code) === 0) {
			process.exitCode = undefined;
		} else {
			process.exitCode = code;
		}
		return undefined as never;
	}) as typeof process.exit);
	process.env[ENV_AGENT_DIR] = agentDir;
	process.chdir(projectDir);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	process.chdir(originalCwd);
	process.exitCode = originalExitCode;
	if (originalAgentDir === undefined) {
		delete process.env[ENV_AGENT_DIR];
	} else {
		process.env[ENV_AGENT_DIR] = originalAgentDir;
	}
	if (originalNycodePackageDir === undefined) {
		delete process.env.NYCODE_PACKAGE_DIR;
	} else {
		process.env.NYCODE_PACKAGE_DIR = originalNycodePackageDir;
	}
	if (originalPath === undefined) {
		delete process.env.PATH;
	} else {
		process.env.PATH = originalPath;
	}
	Object.defineProperty(process, "execPath", { value: originalExecPath, configurable: true });
	rmSync(tempDir, { recursive: true, force: true });
});

/** Install `npm:fake-package` at `installedVersion` with an npm whose registry reports `registryVersion`. */
/** Script text for a fake npm: on `install` it leaves `fake-package` with this package.json in the prefix, as npm does. */
export function fakeNpmInstallsPackage(packageJson: string): string {
	return `if (process.argv.includes("install")) {
const fs=require("node:fs"),path=require("node:path");
const dir=path.join(process.argv[process.argv.indexOf("--prefix")+1],"node_modules","fake-package");
fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"package.json"),${JSON.stringify(packageJson)});}`;
}

export function prepareStaleNpmPackage(installedVersion: string, registryVersion: string): void {
	const installedPath = join(agentDir, "npm", "node_modules", "fake-package");
	mkdirSync(installedPath, { recursive: true });
	writeFileSync(
		join(installedPath, "package.json"),
		JSON.stringify({ name: "fake-package", version: installedVersion }),
	);
	// `npm view` reports the newer version, but `npm install` succeeds without changing anything.
	const fakeNpmPath = join(tempDir, "fake-stale-npm.cjs");
	writeFileSync(
		fakeNpmPath,
		`if (process.argv.includes("view")) console.log(${JSON.stringify(JSON.stringify(registryVersion))});
${fakeNpmInstallsPackage(JSON.stringify({ name: "fake-package", version: installedVersion }))}`,
	);
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ packages: ["npm:fake-package"], npmCommand: [originalExecPath, fakeNpmPath] }),
	);
}

function writeNodeShim(binDir: string, name: string, scriptPath: string): void {
	const shimPath = join(binDir, process.platform === "win32" ? `${name}.cmd` : name);
	writeFileSync(
		shimPath,
		process.platform === "win32"
			? `@echo off\r\n"${originalExecPath}" "${scriptPath}" %*\r\n`
			: `#!/bin/sh\nexec "${originalExecPath}" "${scriptPath}" "$@"\n`,
	);
	chmodSync(shimPath, 0o755);
}

/** Put a `nycode-wrapper` update command and a `nycode` that prints `nycodeVersion` first on PATH. */
export function prepareSelfUpdateCommand(
	nycodeVersion: string,
	exitCode = 0,
): { scriptPath: string; recordPath: string } {
	const binDir = join(tempDir, "self-update-bin");
	const scriptPath = join(tempDir, "self-update.cjs");
	const nycodeScriptPath = join(tempDir, "fake-nycode.cjs");
	const recordPath = join(tempDir, "self-update-record.json");
	mkdirSync(binDir, { recursive: true });
	writeFileSync(
		scriptPath,
		`require("node:fs").writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify(process.argv.slice(2)));
process.exit(${exitCode});
`,
	);
	writeFileSync(nycodeScriptPath, `console.log(${JSON.stringify(nycodeVersion)});\n`);
	writeNodeShim(binDir, "nycode-wrapper", scriptPath);
	writeNodeShim(binDir, "nycode", nycodeScriptPath);
	process.env.PATH = `${binDir}${delimiter}${originalPath ?? ""}`;
	return { scriptPath, recordPath };
}
