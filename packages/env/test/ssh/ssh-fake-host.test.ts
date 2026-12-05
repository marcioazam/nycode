// The remote commands of detection, deployment and launch, against a fake `ssh` program that records and answers them.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connectSsh, deployDaemon, detectPlatform, type RemotePlatform, type SshTarget } from "../../src/index.ts";

describe("SSH remote home validation and Windows cmd launch (S03R0-003, S03R0-004)", () => {
	function createFakeSshTarget(root: string, handlerJs: string): { target: SshTarget; logFile: string } {
		const sshPath = join(root, "fake-ssh");
		const logFile = join(root, "ssh-log.json");
		writeFileSync(
			sshPath,
			`#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const sep = args.indexOf("--");
const commandArgs = sep === -1 ? args : args.slice(sep + 2);
const command = commandArgs.join(" ");
const logFile = ${JSON.stringify(logFile)};
const existing = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, "utf8")) : [];
existing.push({ commandArgs, command });
fs.writeFileSync(logFile, JSON.stringify(existing));
${handlerJs}
`,
			{ mode: 0o755 },
		);
		return {
			target: {
				host: "fake-host",
				knownHostsFile: join(root, "known_hosts"),
				hostKeyAlias: "nycode-env-fake",
				ssh: sshPath,
			},
			logFile,
		};
	}

	/** Verify a command string has no unquoted cmd.exe metacharacters, no %/!, and no leading quote strip hazard. */
	function assertSafeForCmdExe(remoteCommand: string): void {
		expect(remoteCommand.startsWith('"')).toBe(false);
		expect(remoteCommand).not.toMatch(/[%!]/);
		let inQuotes = false;
		for (const ch of remoteCommand) {
			if (ch === '"') {
				inQuotes = !inQuotes;
				continue;
			}
			if (!inQuotes) {
				expect(ch).not.toMatch(/[&|<>^();,]/);
			}
		}
		expect(inQuotes).toBe(false);
	}

	it("rejects empty or relative remote HOME in detectPlatform and deployDaemon (S03R0-003)", async () => {
		const root = mkdtempSync(join(tmpdir(), "nycode-env-home-"));
		try {
			const dummyBinary = join(root, "dummy-daemon");
			writeFileSync(dummyBinary, "daemon-bytes");

			for (const badHome of ["", "relative/path", ".", "../escape"]) {
				const caseDir = mkdtempSync(join(root, "posix-"));
				const { target, logFile } = createFakeSshTarget(
					caseDir,
					`process.stdout.write("PI-ENV-PROBE\\nLinux\\nx86_64\\nGNU/Linux\\n" + ${JSON.stringify(badHome)} + "\\n-\\n-\\n");`,
				);
				await expect(detectPlatform(target)).rejects.toThrow(/home/i);

				const deployLogBefore = existsSync(logFile) ? JSON.parse(readFileSync(logFile, "utf8")).length : 0;
				const remote: RemotePlatform = { platform: "linux", arch: "x64", home: badHome, warnings: [] };
				await expect(deployDaemon(target, remote, dummyBinary)).rejects.toThrow(/home/i);
				const deployLogAfter = existsSync(logFile) ? JSON.parse(readFileSync(logFile, "utf8")).length : 0;
				expect(deployLogAfter).toBe(deployLogBefore);
			}

			for (const badWinHome of ["", "Users\\alice", "C:Users\\alice", "\\Users\\alice"]) {
				const caseDir = mkdtempSync(join(root, "win-"));
				const { target } = createFakeSshTarget(
					caseDir,
					`if (command.startsWith("sh -c")) process.exit(1);
if (command.includes("EncodedCommand")) {
	process.stdout.write("PI-ENV-PROBE\\nWindows\\nX64\\n-\\n" + ${JSON.stringify(badWinHome)} + "\\n-\\n-\\n");
	process.exit(0);
}
process.stdout.write("Windows_NT\\n");`,
				);
				await expect(detectPlatform(target)).rejects.toThrow(/home/i);

				const remote: RemotePlatform = {
					platform: "windows",
					arch: "x64",
					home: badWinHome,
					shell: "cmd",
					warnings: [],
				};
				await expect(deployDaemon(target, remote, dummyBinary)).rejects.toThrow(/home/i);
			}

			// Valid absolute paths are accepted: POSIX, Windows drive, and Windows UNC.
			const posixDir = mkdtempSync(join(root, "ok-posix-"));
			const posixOk = createFakeSshTarget(
				posixDir,
				`process.stdout.write("PI-ENV-PROBE\\nLinux\\nx86_64\\nGNU/Linux\\n/srv/alice\\n-\\n-\\n");`,
			);
			await expect(detectPlatform(posixOk.target)).resolves.toMatchObject({
				platform: "linux",
				arch: "x64",
				home: "/srv/alice",
			});

			for (const okWinHome of ["C:\\Users\\alice", "\\\\fileserver\\profiles\\alice"]) {
				const winDir = mkdtempSync(join(root, "ok-win-"));
				const winOk = createFakeSshTarget(
					winDir,
					`if (command.startsWith("sh -c")) process.exit(1);
if (command.includes("EncodedCommand")) {
	process.stdout.write("PI-ENV-PROBE\\nWindows\\nX64\\n-\\n" + ${JSON.stringify(okWinHome)} + "\\n-\\n-\\n");
	process.exit(0);
}
process.stdout.write("Windows_NT\\n");`,
				);
				await expect(detectPlatform(winOk.target)).resolves.toMatchObject({
					platform: "windows",
					arch: "x64",
					home: okWinHome,
					shell: "cmd",
				});
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("safely launches Windows daemon when cmd.exe home contains metacharacters (S03R0-004)", async () => {
		const root = mkdtempSync(join(tmpdir(), "nycode-env-cmd-"));
		try {
			const dummyBinary = join(root, "dummy-daemon.exe");
			writeFileSync(dummyBinary, "windows-daemon-bytes");
			const expectedHash = createHash("sha256").update("windows-daemon-bytes").digest("hex").slice(0, 32);
			const trickyHome = "C:\\Users\\a&b%OS%^c";
			const expectedFile = `${trickyHome}\\.nycode\\mobile\\tools\\nycode-env-${expectedHash}.exe`;

			const { target, logFile } = createFakeSshTarget(
				root,
				`if (command.startsWith("sh -c")) process.exit(1);
if (command.includes("EncodedCommand")) {
	const encoded = command.split("-EncodedCommand ")[1];
	const decoded = Buffer.from(encoded, "base64").toString("utf16le");
	if (decoded.includes("PI-ENV-PROBE")) {
		process.stdout.write("PI-ENV-PROBE\\nWindows\\nX64\\n-\\n" + ${JSON.stringify(trickyHome)} + "\\n-\\n-\\n");
		process.exit(0);
	}
	if (decoded.includes("Test-Path")) {
		process.stdout.write("present\\n");
		process.exit(0);
	}
}
if (command === "echo %OS%") {
	process.stdout.write("Windows_NT\\n");
	process.exit(0);
}
process.exit(1);`,
			);

			const { connection, remote } = await connectSsh({ ...target, binary: dummyBinary });
			expect(remote.shell).toBe("cmd");
			try {
				await expect(connection.info()).rejects.toThrow();
			} finally {
				connection.close();
			}

			const calls = JSON.parse(readFileSync(logFile, "utf8")) as Array<{
				commandArgs: string[];
				command: string;
			}>;
			const launchCall = calls.at(-1);
			if (!launchCall) throw new Error("Expected SSH launch call");
			expect(launchCall.commandArgs.slice(-3, -1)).toEqual(["serve", "--token"]);
			assertSafeForCmdExe(launchCall.command);

			const b64Match = launchCall.command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
			if (!b64Match) throw new Error(`Expected base64 path in command: ${launchCall.command}`);
			expect(Buffer.from(b64Match[1] ?? "", "base64").toString("utf8")).toBe(expectedFile);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("preserves other hash-named daemons during concurrent deployments (S03R0-005)", async () => {
		const root = mkdtempSync(join(tmpdir(), "nycode-env-concurrent-"));
		try {
			const remoteHome = join(root, "remote-home");
			mkdirSync(remoteHome, { recursive: true });
			const binaryA = join(root, "daemon-a");
			const binaryB = join(root, "daemon-b");
			writeFileSync(binaryA, "daemon-bytes-version-a");
			writeFileSync(binaryB, "daemon-bytes-version-b");

			// Fake ssh that executes the remote POSIX command locally against `remoteHome`.
			const { target } = createFakeSshTarget(
				root,
				`const { spawnSync } = require("node:child_process");
const result = spawnSync("sh", ["-c", command], { input: fs.readFileSync(0) });
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.exit(result.status ?? 1);`,
			);
			const remote: RemotePlatform = { platform: "linux", arch: "x64", home: remoteHome, warnings: [] };

			const pathA = await deployDaemon(target, remote, binaryA);
			const pathB = await deployDaemon(target, remote, binaryB);

			expect(pathA).not.toBe(pathB);
			expect(existsSync(pathA)).toBe(true);
			expect(existsSync(pathB)).toBe(true);
			expect(readFileSync(pathA, "utf8")).toBe("daemon-bytes-version-a");
			expect(readFileSync(pathB, "utf8")).toBe("daemon-bytes-version-b");

			// Windows upload script must also not delete other hash-named daemons.
			const winDir = mkdtempSync(join(root, "win-"));
			const winFake = createFakeSshTarget(
				winDir,
				`const encoded = command.split("-EncodedCommand ")[1];
const decoded = Buffer.from(encoded, "base64").toString("utf16le");
if (decoded.includes("Test-Path")) {
	process.stdout.write("missing\\n");
	process.exit(0);
}
process.stdout.write("deployed\\n");
process.exit(0);`,
			);
			const winRemote: RemotePlatform = {
				platform: "windows",
				arch: "x64",
				home: "C:\\Users\\alice",
				shell: "powershell",
				warnings: [],
			};
			await deployDaemon(winFake.target, winRemote, binaryB);
			const winCalls = JSON.parse(readFileSync(winFake.logFile, "utf8")) as Array<{ command: string }>;
			const encodedUpload = winCalls.at(-1)?.command.split("-EncodedCommand ")[1];
			if (encodedUpload === undefined) throw new Error("Expected an encoded PowerShell upload");
			const decodedUpload = Buffer.from(encodedUpload, "base64").toString("utf16le");
			expect(decodedUpload).not.toContain("Get-ChildItem");
			expect(decodedUpload).not.toContain("nycode-env-*.exe");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
