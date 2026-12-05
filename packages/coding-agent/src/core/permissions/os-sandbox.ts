/**
 * Opt-in OS kernel sandbox for local shell execution (`settings.sandbox.mode: "off" | "workspace-write"`).
 *
 * Uses `bwrap` (bubblewrap) on Linux and `sandbox-exec` (Seatbelt) on macOS with zero token or
 * tool-schema overhead. Writable roots are canonicalized and symbolic links are rejected so a
 * workspace symlink cannot grant write access outside the intended directory tree.
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { getOutputDir } from "../../fs/output-files.ts";
import type { ShellConfig } from "../../process/shell.ts";

export type OsSandboxMode = "off" | "workspace-write";

export interface OsSandboxSettings {
	mode: OsSandboxMode;
	writableRoots: string[];
	allowNetwork: boolean;
}

export interface OsSandboxProbeResult {
	supported: boolean;
	backend: "bwrap" | "sandbox-exec" | "unsupported";
	reason?: string;
}

const probeCache = new Map<NodeJS.Platform, OsSandboxProbeResult>();

/**
 * Validate and canonicalize writable root directories.
 * Rejects any root that is itself a symbolic link (`lstatSync().isSymbolicLink()`) so symlinked
 * roots cannot silently widen kernel bind-mount permissions.
 */
export function canonicalizeSandboxWritableRoots(cwd: string, extraRoots: readonly string[] = []): string[] {
	const candidates = [cwd, ...extraRoots];
	const resolved = new Set<string>();

	for (const raw of candidates) {
		if (!raw.trim()) continue;
		const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
		if (!existsSync(abs)) {
			throw new Error(`Sandbox writable root does not exist: ${abs}`);
		}
		const linkStat = lstatSync(abs);
		if (linkStat.isSymbolicLink()) {
			throw new Error(`Sandbox writable root must not be a symbolic link: ${abs}`);
		}
		if (!linkStat.isDirectory()) {
			throw new Error(`Sandbox writable root is not a directory: ${abs}`);
		}
		resolved.add(realpathSync(abs));
	}

	return [...resolved];
}

// The whole `.git` (directory or worktree pointer file) is read-only, not just hooks and config: with only those
// protected, a command could rename `.git`, recreate it with `core.hooksPath` and have the host's next git run its
// hooks. A bind-mounted `.git` cannot be renamed (EBUSY). Cost: git writes (commit, fetch) fail inside the sandbox.
function collectProtectedGitPaths(writableRoots: readonly string[]): string[] {
	const protectedPaths: string[] = [];
	for (const root of writableRoots) {
		const candidate = join(root, ".git");
		try {
			if (existsSync(candidate) && !lstatSync(candidate).isSymbolicLink()) {
				protectedPaths.push(candidate);
			}
		} catch {
			// Skip unreadable paths.
		}
	}
	return protectedPaths;
}

/** Probe whether the host OS kernel and sandbox binary (`bwrap` or `sandbox-exec`) are operational. */
export function probeOsSandbox(
	platform: NodeJS.Platform = process.platform,
	forceRefresh = false,
): OsSandboxProbeResult {
	if (!forceRefresh) {
		const cached = probeCache.get(platform);
		if (cached) return cached;
	}

	let result: OsSandboxProbeResult;
	if (platform === "linux") {
		try {
			const res = spawnSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "true"], {
				encoding: "utf-8",
				timeout: 3000,
			});
			if (res.status === 0) {
				result = { supported: true, backend: "bwrap" };
			} else {
				const detail = (res.stderr || res.error?.message || `exit ${res.status}`).trim();
				result = { supported: false, backend: "bwrap", reason: detail || "bwrap probe failed" };
			}
		} catch (err) {
			result = {
				supported: false,
				backend: "bwrap",
				reason: err instanceof Error ? err.message : String(err),
			};
		}
	} else if (platform === "darwin") {
		try {
			const res = spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
				encoding: "utf-8",
				timeout: 3000,
			});
			if (res.status === 0) {
				result = { supported: true, backend: "sandbox-exec" };
			} else {
				const detail = (res.stderr || res.error?.message || `exit ${res.status}`).trim();
				result = { supported: false, backend: "sandbox-exec", reason: detail || "sandbox-exec probe failed" };
			}
		} catch (err) {
			result = {
				supported: false,
				backend: "sandbox-exec",
				reason: err instanceof Error ? err.message : String(err),
			};
		}
	} else {
		result = {
			supported: false,
			backend: "unsupported",
			reason: `OS kernel sandbox is not supported on platform "${platform}"`,
		};
	}

	probeCache.set(platform, result);
	return result;
}

function escapeSeatbeltLiteral(pathValue: string): string {
	return pathValue.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function buildDarwinSeatbeltProfile(
	writableRoots: readonly string[],
	protectedPaths: readonly string[],
	allowNetwork: boolean,
): string {
	const lines: string[] = [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		'(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty"))',
	];
	for (const root of writableRoots) {
		lines.push(`(allow file-write* (subpath "${escapeSeatbeltLiteral(root)}"))`);
	}
	for (const prot of protectedPaths) {
		lines.push(
			`(deny file-write* (literal "${escapeSeatbeltLiteral(prot)}") (subpath "${escapeSeatbeltLiteral(prot)}"))`,
		);
	}
	if (!allowNetwork) {
		lines.push("(deny network*)");
	}
	return lines.join("\n");
}

/**
 * Wrap a resolved `ShellConfig` invocation inside `bwrap` (Linux) or `sandbox-exec` (macOS) when
 * `sandbox.mode === "workspace-write"`. Returns `shellConfig` unchanged when `mode === "off"`.
 */
export function wrapShellConfigWithOsSandbox(
	shellConfig: ShellConfig,
	cwd: string,
	sandbox: OsSandboxSettings | undefined,
	platform: NodeJS.Platform = process.platform,
): ShellConfig {
	if (!sandbox || sandbox.mode === "off") {
		return shellConfig;
	}

	const probe = probeOsSandbox(platform);
	if (!probe.supported) {
		throw new Error(
			`OS sandbox (${probe.backend}) is enabled ("workspace-write") but unavailable: ${probe.reason ?? "unknown reason"}`,
		);
	}

	const writableRoots = canonicalizeSandboxWritableRoots(cwd, sandbox.writableRoots);
	const protectedPaths = collectProtectedGitPaths(writableRoots);

	if (platform === "linux") {
		const realTmp = existsSync(tmpdir()) ? realpathSync(tmpdir()) : "/tmp";
		const args: string[] = [
			"--ro-bind",
			"/",
			"/",
			"--dev",
			"/dev",
			"--proc",
			"/proc",
			"--tmpfs",
			realTmp,
			"--unshare-pid",
			"--die-with-parent",
		];
		if (!sandbox.allowNetwork) {
			args.push("--unshare-net");
		}
		for (const root of writableRoots) {
			args.push("--bind", root, root);
		}
		for (const prot of protectedPaths) {
			args.push("--ro-bind", prot, prot);
		}
		args.push("--chdir", realpathSync(cwd), "--", shellConfig.shell, ...shellConfig.args);
		return {
			shell: "bwrap",
			args,
			commandTransport: shellConfig.commandTransport,
		};
	}

	if (platform === "darwin") {
		const darwinWritable = [...writableRoots];
		const outDir = getOutputDir();
		if (existsSync(outDir)) {
			darwinWritable.push(realpathSync(outDir));
		}
		const profile = buildDarwinSeatbeltProfile(darwinWritable, protectedPaths, sandbox.allowNetwork);
		return {
			shell: "sandbox-exec",
			args: ["-p", profile, shellConfig.shell, ...shellConfig.args],
			commandTransport: shellConfig.commandTransport,
		};
	}

	throw new Error(`OS sandbox is not supported on platform "${platform}"`);
}

/** Classify whether a non-zero command failure originated from the sandbox runner rather than the guest command. */
export function classifySandboxRunnerFailure(output: string, exitCode: number | null): string | undefined {
	if (exitCode === 0) return undefined;
	if (/bwrap:\s*(?:Can't|Creating new namespace failed|setting up uid map|No permissions to create)/i.test(output)) {
		return "Linux bubblewrap (bwrap) failed to initialize unprivileged namespaces on this host.";
	}
	if (/sandbox-exec:\s*(?:sandbox_apply|invalid profile)/i.test(output)) {
		return "macOS Seatbelt (sandbox-exec) rejected or failed to apply the sandbox profile.";
	}
	return undefined;
}
