// Package commands: self-update checks, managed releases, configured commands, npm and pnpm updates.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import lockfile from "proper-lockfile";
import { describe, expect, it, vi } from "vitest";
import { PACKAGE_NAME, VERSION } from "../../../src/config.ts";
import { main } from "../../../src/main.ts";
import {
	agentDir,
	getNewerPatchVersion,
	mockManagedUpdate,
	originalExecPath,
	prepareManagedInstall,
	prepareSelfUpdateCommand,
	projectDir,
	runPackageCommandDirectly,
	tempDir,
} from "./package-commands-test-support.ts";

describe("package commands", () => {
	it("allows explicit self-update checks when automatic version checks are disabled", async () => {
		const previousSkipVersionCheck = process.env.NYCODE_SKIP_VERSION_CHECK;
		process.env.NYCODE_SKIP_VERSION_CHECK = "1";
		const fetchMock = vi.fn(async () => Response.json({ tag_name: `v${VERSION}` }));
		vi.stubGlobal("fetch", fetchMock);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

			expect(fetchMock).toHaveBeenCalledOnce();
			expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
				`nycode is already up to date (v${VERSION})`,
			);
			expect(errorSpy).not.toHaveBeenCalled();
			expect(process.exitCode).toBeUndefined();
		} finally {
			if (previousSkipVersionCheck === undefined) {
				delete process.env.NYCODE_SKIP_VERSION_CHECK;
			} else {
				process.env.NYCODE_SKIP_VERSION_CHECK = previousSkipVersionCheck;
			}
		}
	});

	it("retries a transient self-update version check", async () => {
		const previousSkipVersionCheck = process.env.NYCODE_SKIP_VERSION_CHECK;
		delete process.env.NYCODE_SKIP_VERSION_CHECK;
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new Error("fetch failed"))
			.mockRejectedValueOnce(new Error("fetch failed"))
			.mockResolvedValueOnce(Response.json({ tag_name: `v${VERSION}` }));
		vi.stubGlobal("fetch", fetchMock);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();
			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(errorSpy).not.toHaveBeenCalled();
		} finally {
			if (previousSkipVersionCheck === undefined) delete process.env.NYCODE_SKIP_VERSION_CHECK;
			else process.env.NYCODE_SKIP_VERSION_CHECK = previousSkipVersionCheck;
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("updates installer-managed Nycode through a staged immutable release", async () => {
		const targetVersion = getNewerPatchVersion();
		const { managedRoot, npmRecordPath } = prepareManagedInstall(targetVersion);
		const abandonedStage = join(managedRoot, "staging", "update-abandoned");
		mkdirSync(abandonedStage, { recursive: true });
		writeFileSync(join(abandonedStage, "partial"), "partial");
		const abandonedLock = join(managedRoot, "update.lock");
		mkdirSync(abandonedLock);
		utimesSync(abandonedLock, new Date(0), new Date(0));
		mockManagedUpdate(targetVersion);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(readFileSync(join(managedRoot, "current-version"), "utf8")).toBe(`${targetVersion}\n`);
		expect(existsSync(join(managedRoot, "releases", targetVersion))).toBe(true);
		expect(existsSync(join(managedRoot, "releases", VERSION, "active.txt"))).toBe(true);
		expect(readdirSync(join(managedRoot, "staging"))).toEqual([]);
		expect(JSON.parse(readFileSync(npmRecordPath, "utf8")) as string[]).toEqual(
			expect.arrayContaining(["ci", "--ignore-scripts"]),
		);
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			`Updated nycode from ${VERSION} to ${targetVersion}`,
		);
		expect(errorSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	it("does not update a managed install without an installer API base, and points at GitHub Releases", async () => {
		const targetVersion = getNewerPatchVersion();
		const { managedRoot } = prepareManagedInstall(targetVersion);
		vi.stubEnv("NYCODE_INSTALLER_API_BASE", "");
		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url === "https://api.github.com/repos/marcioazam/Nycode/releases/latest") {
				return Response.json({ tag_name: `v${targetVersion}` });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		});
		vi.stubGlobal("fetch", fetchMock);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			"https://github.com/marcioazam/Nycode/releases",
		);
		expect(existsSync(join(managedRoot, "releases", targetVersion))).toBe(false);
		expect(process.exitCode).toBe(1);
	});

	it("accepts a managed install marker with a UTF-8 BOM", async () => {
		const targetVersion = getNewerPatchVersion();
		const { managedRoot } = prepareManagedInstall(targetVersion);
		writeFileSync(
			join(managedRoot, "managed-install.json"),
			`\uFEFF${JSON.stringify({ kind: "nycode-managed-install", schemaVersion: 1, layout: "releases-v1" })}\r\n`,
		);
		mockManagedUpdate(targetVersion);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(readFileSync(join(managedRoot, "current-version"), "utf8")).toBe(`${targetVersion}\n`);
		expect(errorSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	it("removes older managed releases after an update", async () => {
		// https://github.com/earendil-works/pi/issues/10392
		const targetVersion = getNewerPatchVersion();
		const { managedRoot } = prepareManagedInstall(targetVersion);
		const releasesRoot = join(managedRoot, "releases");
		mkdirSync(join(releasesRoot, "0.0.1", "node_modules"), { recursive: true });
		mkdirSync(join(releasesRoot, "0.0.2-beta.1"), { recursive: true });
		mkdirSync(join(releasesRoot, "not-a-release"), { recursive: true });
		mockManagedUpdate(targetVersion);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(readdirSync(releasesRoot).sort()).toEqual([VERSION, "not-a-release", targetVersion].sort());
		expect(errorSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	it.skipIf(process.platform === "win32")(
		"verifies a managed update with the running Node when an older node is first on PATH",
		async () => {
			// https://github.com/earendil-works/pi/issues/12048
			const targetVersion = getNewerPatchVersion();
			const { managedRoot } = prepareManagedInstall(targetVersion, 0, true);
			const oldNodeDir = join(tempDir, "old-node");
			mkdirSync(oldNodeDir, { recursive: true });
			const oldNodePath = join(oldNodeDir, "node");
			writeFileSync(oldNodePath, "#!/bin/sh\necho 'unsupported old node' >&2\nexit 1\n");
			chmodSync(oldNodePath, 0o755);
			process.env.PATH = `${oldNodeDir}${delimiter}${process.env.PATH ?? ""}`;
			mockManagedUpdate(targetVersion);
			vi.spyOn(console, "log").mockImplementation(() => {});
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

			expect(errorSpy).not.toHaveBeenCalled();
			expect(readFileSync(join(managedRoot, "current-version"), "utf8")).toBe(`${targetVersion}\n`);
		},
	);

	it("rejects a concurrent managed update", async () => {
		const targetVersion = getNewerPatchVersion();
		const { managedRoot, npmRecordPath } = prepareManagedInstall(targetVersion);
		const releaseLock = await lockfile.lock(join(managedRoot, "update"), { realpath: false });
		mockManagedUpdate(targetVersion);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();
		} finally {
			await releaseLock();
		}

		expect(readFileSync(join(managedRoot, "current-version"), "utf8")).toBe(`${VERSION}\n`);
		expect(existsSync(npmRecordPath)).toBe(false);
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).not.toContain("Updated nycode from");
		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			"Another managed Nycode update is already running.",
		);
		expect(process.exitCode).toBe(1);
	});

	it("rejects forced managed reinstalls", async () => {
		const targetVersion = getNewerPatchVersion();
		const { npmRecordPath } = prepareManagedInstall(targetVersion);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self", "--force"])).resolves.toBeUndefined();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(existsSync(npmRecordPath)).toBe(false);
		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			"Managed nycode installations do not support --force",
		);
		expect(process.exitCode).toBe(1);
	});

	it("runs NYCODE_SELF_UPDATE_COMMAND instead of the managed update and the selfUpdateCommand setting", async () => {
		const targetVersion = getNewerPatchVersion();
		const { npmRecordPath } = prepareManagedInstall(targetVersion);
		const { scriptPath, recordPath } = prepareSelfUpdateCommand(targetVersion);
		const settingRecordPath = join(tempDir, "setting-record.json");
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ selfUpdateCommand: [originalExecPath, scriptPath, settingRecordPath] }),
		);
		vi.stubEnv("NYCODE_SELF_UPDATE_COMMAND", "nycode-wrapper upgrade {installSpec} {version}");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ tag_name: `v${targetVersion}` })),
		);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(JSON.parse(readFileSync(recordPath, "utf8")) as string[]).toEqual([
			"upgrade",
			`${PACKAGE_NAME}@${targetVersion}`,
			targetVersion,
		]);
		expect(existsSync(npmRecordPath)).toBe(false);
		const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
		// Like mise, the command leaves this installation untouched; the nycode on PATH reports the new version.
		expect(stdout).toContain(`Updated nycode from ${VERSION} to ${targetVersion}`);
		expect(errorSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	// Audit 25: a self-update run from inside a hostile project must not pick up its .npmrc or relative PATH entries.
	it.skipIf(process.platform === "win32")(
		"runs the self-update command outside the project with only absolute PATH entries",
		async () => {
			const targetVersion = getNewerPatchVersion();
			prepareManagedInstall(targetVersion);
			prepareSelfUpdateCommand(targetVersion);
			const probePath = join(tempDir, "probe.cjs");
			const probeRecord = join(tempDir, "probe-record.json");
			writeFileSync(
				probePath,
				`require("node:fs").writeFileSync(${JSON.stringify(probeRecord)}, JSON.stringify({ cwd: process.cwd(), path: process.env.PATH }));\n`,
			);
			process.env.PATH = `.${delimiter}relative-bin${delimiter}${process.env.PATH ?? ""}`;
			vi.stubEnv("NYCODE_SELF_UPDATE_COMMAND", `${originalExecPath} ${probePath}`);
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => Response.json({ tag_name: `v${targetVersion}` })),
			);
			vi.spyOn(console, "log").mockImplementation(() => {});
			vi.spyOn(console, "error").mockImplementation(() => {});

			await runPackageCommandDirectly(["update", "--self"]);

			const record = JSON.parse(readFileSync(probeRecord, "utf8")) as { cwd: string; path: string };
			expect(realpathSync(record.cwd)).toBe(realpathSync(tmpdir()));
			expect(record.path.split(delimiter).every((entry) => entry.startsWith("/"))).toBe(true);
		},
	);

	it("runs the global selfUpdateCommand setting only when a newer release exists", async () => {
		const targetVersion = getNewerPatchVersion();
		const { scriptPath, recordPath } = prepareSelfUpdateCommand(targetVersion);
		const projectRecordPath = join(tempDir, "project-record.json");
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ selfUpdateCommand: [originalExecPath, scriptPath, "{packageName}"] }),
		);
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(
			join(projectDir, ".nycode", "settings.json"),
			JSON.stringify({ selfUpdateCommand: [originalExecPath, scriptPath, projectRecordPath] }),
		);
		vi.stubEnv("NYCODE_SELF_UPDATE_COMMAND", "");
		const fetchMock = vi.fn(async () => Response.json({ tag_name: `v${VERSION}` }));
		vi.stubGlobal("fetch", fetchMock);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();
		expect(existsSync(recordPath)).toBe(false);
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			`nycode is already up to date (v${VERSION})`,
		);

		fetchMock.mockImplementation(async () => Response.json({ tag_name: `v${targetVersion}` }));
		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();
		expect(JSON.parse(readFileSync(recordPath, "utf8")) as string[]).toEqual([PACKAGE_NAME]);
		expect(process.exitCode).toBeUndefined();
	});

	it("warns when the nycode on PATH does not report the new version", async () => {
		const targetVersion = getNewerPatchVersion();
		prepareSelfUpdateCommand(VERSION);
		vi.stubEnv("NYCODE_SELF_UPDATE_COMMAND", "nycode-wrapper upgrade");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ tag_name: `v${targetVersion}` })),
		);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
		expect(stdout).toContain(
			`Ran nycode-wrapper upgrade, but \`nycode --version\` reports ${VERSION}, not ${targetVersion}.`,
		);
		expect(stdout).not.toContain("Updated nycode from");
		expect(process.exitCode).toBeUndefined();
	});

	it("fails when the configured self-update command fails", async () => {
		prepareSelfUpdateCommand(VERSION, 23);
		vi.stubEnv("NYCODE_SELF_UPDATE_COMMAND", "nycode-wrapper upgrade");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ tag_name: `v${getNewerPatchVersion()}` })),
		);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			"nycode-wrapper upgrade exited with code 23",
		);
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).not.toContain("Ran nycode-wrapper");
		expect(process.exitCode).toBe(1);
	});

	it("keeps the managed release active when its update fails", async () => {
		const targetVersion = getNewerPatchVersion();
		const { managedRoot } = prepareManagedInstall(targetVersion, 23);
		mkdirSync(join(managedRoot, "releases", "0.0.1"), { recursive: true });
		mockManagedUpdate(targetVersion);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(readFileSync(join(managedRoot, "current-version"), "utf8")).toBe(`${VERSION}\n`);
		expect(existsSync(join(managedRoot, "releases", targetVersion))).toBe(false);
		expect(existsSync(join(managedRoot, "releases", "0.0.1"))).toBe(true);
		expect(readdirSync(join(managedRoot, "staging"))).toEqual([]);
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).not.toContain("Updated nycode from");
		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain("exited with code 23");
		expect(process.exitCode).toBe(1);
	});

	it("keeps npm self-updates non-managed when the managed environment is inherited", async () => {
		const globalPrefix = join(tempDir, "global-prefix");
		const projectPrefix = join(tempDir, "project-prefix");
		const selfPackageDir = join(globalPrefix, "lib", "node_modules", "@nycode", "coding-agent");
		const inheritedManagedRoot = join(tempDir, "inherited-managed-install");
		mkdirSync(join(inheritedManagedRoot, "releases"), { recursive: true });
		writeFileSync(
			join(inheritedManagedRoot, "managed-install.json"),
			JSON.stringify({ kind: "nycode-managed-install", schemaVersion: 1, layout: "releases-v1" }),
		);
		vi.stubEnv("NYCODE_MANAGED_INSTALL_ROOT", inheritedManagedRoot);
		const fakeNpmPath = join(tempDir, "fake-npm.cjs");
		const recordPath = join(tempDir, "self-update.json");
		mkdirSync(selfPackageDir, { recursive: true });
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(
			fakeNpmPath,
			`const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2),prefix=args[args.indexOf("--prefix")+1];
if(args.includes("root")) console.log(path.join(prefix,"lib","node_modules"));
else fs.writeFileSync(${JSON.stringify(recordPath)},JSON.stringify(args));
`,
		);
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ npmCommand: [originalExecPath, fakeNpmPath, "--prefix", globalPrefix] }, null, 2),
		);
		writeFileSync(
			join(projectDir, ".nycode", "settings.json"),
			JSON.stringify({ npmCommand: [originalExecPath, fakeNpmPath, "--prefix", projectPrefix] }, null, 2),
		);
		process.env.NYCODE_PACKAGE_DIR = selfPackageDir;
		Object.defineProperty(process, "execPath", {
			value: join(selfPackageDir, "dist", "cli.js"),
			configurable: true,
		});
		const fetchMock = vi.fn(async () => Response.json({ tag_name: `v${VERSION}` }));
		vi.stubGlobal("fetch", fetchMock);

		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self", "--force"])).resolves.toBeUndefined();

			expect(process.exitCode).toBeUndefined();
			expect(errorSpy).not.toHaveBeenCalled();
			expect(fetchMock).toHaveBeenCalledOnce();
			const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
			const recordedArgs = JSON.parse(readFileSync(recordPath, "utf-8")) as string[];
			expect(recordedArgs).toContain(globalPrefix);
			expect(recordedArgs).toContain(`${PACKAGE_NAME}@${VERSION}`);
			expect(recordedArgs).not.toContain(PACKAGE_NAME);
			expect(recordedArgs).not.toContain(projectPrefix);
			expect(stdout).toContain(`Updated nycode from ${VERSION} to ${VERSION}`);
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("installs the current package name during self-update", async () => {
		const globalPrefix = join(tempDir, "global-prefix");
		const selfPackageDir = join(globalPrefix, "lib", "node_modules", "@nycode", "coding-agent");
		const fakeNpmPath = join(tempDir, "fake-npm.cjs");
		const recordPath = join(tempDir, "self-update.json");
		mkdirSync(selfPackageDir, { recursive: true });
		writeFileSync(
			fakeNpmPath,
			`const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2),prefix=args[args.indexOf("--prefix")+1];
if(args.includes("root")) console.log(path.join(prefix,"lib","node_modules"));
else fs.writeFileSync(${JSON.stringify(recordPath)},JSON.stringify(args));
`,
		);
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ npmCommand: [originalExecPath, fakeNpmPath, "--prefix", globalPrefix] }, null, 2),
		);
		process.env.NYCODE_PACKAGE_DIR = selfPackageDir;
		Object.defineProperty(process, "execPath", {
			value: join(selfPackageDir, "dist", "cli.js"),
			configurable: true,
		});
		const targetVersion = getNewerPatchVersion();
		const fetchMock = vi.fn(async () => Response.json({ tag_name: `v${targetVersion}` }));
		vi.stubGlobal("fetch", fetchMock);

		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

			expect(process.exitCode).toBeUndefined();
			expect(errorSpy).not.toHaveBeenCalled();
			expect(fetchMock).toHaveBeenCalledOnce();
			const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
			const recordedArgs = JSON.parse(readFileSync(recordPath, "utf-8")) as string[];
			expect(recordedArgs).toContain(`${PACKAGE_NAME}@${targetVersion}`);
			expect(recordedArgs).not.toContain(PACKAGE_NAME);
			expect(stdout).toContain(`Updated nycode from ${VERSION} to ${targetVersion}`);
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("prints a pnpm metadata hint when self-update fails", async () => {
		const globalRoot = join(tempDir, "pnpm", "global", "v11");
		const selfPackageDir = join(globalRoot, "node_modules", "@nycode", "coding-agent");
		const fakeBinDir = join(tempDir, "bin");
		const fakePnpmPath = join(fakeBinDir, process.platform === "win32" ? "pnpm.cmd" : "pnpm");
		mkdirSync(selfPackageDir, { recursive: true });
		mkdirSync(fakeBinDir, { recursive: true });
		writeFileSync(join(selfPackageDir, "package.json"), JSON.stringify({ name: PACKAGE_NAME, version: VERSION }));
		const fakePnpmScript =
			process.platform === "win32"
				? `@echo off\r\nif "%1"=="root" if "%2"=="-g" (echo ${globalRoot} & exit /b 0)\r\nexit /b 23\r\n`
				: `#!/bin/sh\nif [ "$1" = "root" ] && [ "$2" = "-g" ]; then\n\tprintf '%s\\n' '${globalRoot.replaceAll("'", "'\\''")}'\n\texit 0\nfi\nexit 23\n`;
		writeFileSync(fakePnpmPath, fakePnpmScript);
		chmodSync(fakePnpmPath, 0o755);
		process.env.PATH = `${fakeBinDir}${process.env.PATH ? `${delimiter}${process.env.PATH}` : ""}`;
		process.env.NYCODE_PACKAGE_DIR = selfPackageDir;
		Object.defineProperty(process, "execPath", {
			value: join(tempDir, "pnpm", "bin", "node"),
			configurable: true,
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ tag_name: `v${getNewerPatchVersion()}` })),
		);

		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

			expect(process.exitCode).toBe(1);
			const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
			const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stdout).not.toContain("Updated nycode");
			expect(stderr).toContain("exited with code 23");
			expect(stderr).toContain("If pnpm reports missing package versions");
			expect(stderr).toContain("Run `pnpm store prune` and retry `nycode update --self`.");
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("fails self-update when the npm package installation fails", async () => {
		const globalPrefix = join(tempDir, "global-prefix");
		const selfPackageDir = join(globalPrefix, "lib", "node_modules", "@nycode", "coding-agent");
		const fakeNpmPath = join(tempDir, "fake-npm-fail.cjs");
		const recordPath = join(tempDir, "self-update-fail.json");
		mkdirSync(selfPackageDir, { recursive: true });
		writeFileSync(
			fakeNpmPath,
			`const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2),prefix=args[args.indexOf("--prefix")+1];
if(args.includes("root")) {
	console.log(path.join(prefix,"lib","node_modules"));
	process.exit(0);
}
const records=fs.existsSync(${JSON.stringify(recordPath)})?JSON.parse(fs.readFileSync(${JSON.stringify(recordPath)},"utf-8")):[];
records.push(args);
fs.writeFileSync(${JSON.stringify(recordPath)},JSON.stringify(records));
if(args.includes("install")) process.exit(23);
`,
		);
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ npmCommand: [originalExecPath, fakeNpmPath, "--prefix", globalPrefix] }, null, 2),
		);
		process.env.NYCODE_PACKAGE_DIR = selfPackageDir;
		Object.defineProperty(process, "execPath", {
			value: join(selfPackageDir, "dist", "cli.js"),
			configurable: true,
		});
		const targetVersion = getNewerPatchVersion();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ tag_name: `v${targetVersion}` })),
		);

		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

			expect(process.exitCode).toBe(1);
			const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
			const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stdout).not.toContain(`Updated nycode`);
			expect(stderr).toContain("exited with code 23");
			const recordedCalls = JSON.parse(readFileSync(recordPath, "utf-8")) as string[][];
			expect(recordedCalls).toEqual([expect.arrayContaining(["install", "-g", `${PACKAGE_NAME}@${targetVersion}`])]);
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("suggests the configured source when update input omits the npm prefix", async () => {
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:pi-formatter"] }, null, 2));

		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

		try {
			await expect(main(["update", "pi-formatter"])).resolves.toBeUndefined();

			const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stderr).toContain("Did you mean npm:pi-formatter?");
			expect(stdout).not.toContain("Updated pi-formatter");
			expect(process.exitCode).toBe(1);

			const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { packages?: string[] };
			expect(settings.packages).toContain("npm:pi-formatter");
		} finally {
			errorSpy.mockRestore();
			logSpy.mockRestore();
		}
	});

	it.skipIf(process.platform === "win32")("rejects updating the Windows managed install from WSL", async () => {
		// https://github.com/earendil-works/pi/issues/12172
		const targetVersion = getNewerPatchVersion();
		const { managedRoot, npmRecordPath } = prepareManagedInstall(targetVersion);
		writeFileSync(
			join(managedRoot, "managed-install.json"),
			`${JSON.stringify({
				kind: "nycode-managed-install",
				schemaVersion: 1,
				layout: "releases-v1",
				entrypoint: { type: "script", path: "C:\\Users\\user\\.nycode\\agent\\bin\\nycode.cmd" },
			})}\r\n`,
		);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--self"])).resolves.toBeUndefined();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(existsSync(npmRecordPath)).toBe(false);
		expect(readFileSync(join(managedRoot, "current-version"), "utf8")).toBe(`${VERSION}\n`);
		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			"Running the Windows installation from WSL is unsupported",
		);
		expect(process.exitCode).toBe(1);
	});
});
