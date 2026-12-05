/**
 * macOS OS Sandbox backend using Seatbelt (`sandbox-exec` + deterministic SBPL profiles).
 *
 * Rules are emitted deterministically with canonical `/private/{tmp,var,etc}` expansion
 * and strict SBPL last-match-wins ordering (`deny > allow` for writes; `allowRead`
 * carve-outs after `denyRead`).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { realpathOr } from "../../extensions/_shared/util/values.ts";
import type { SandboxConfig } from "./config.ts";
import type { MaskedFileBinding } from "./credentials.ts";

export const DEFAULT_SANDBOX_EXEC_PATH = "/usr/bin/sandbox-exec";

export type MacosProbeResult = { kind: "available"; sandboxExecPath: string } | { kind: "unavailable"; reason: string };

export interface MacosSeatbeltProfileOptions {
	config: SandboxConfig;
	httpPort: number;
	socksPort: number;
	sessionTmpDir: string;
	maskedFiles?: readonly MaskedFileBinding[];
	/** Optional path canonicalizer seam for deterministic cross-platform tests. */
	canonicalizePath?: (target: string) => string[];
}

export interface MacosSeatbeltBuildOptions extends MacosSeatbeltProfileOptions {
	sandboxExecPath?: string | undefined;
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	caEnvVars?: Record<string, string> | undefined;
	shellPath?: string | undefined;
}

export interface MacosSeatbeltInvocation {
	file: string;
	args: string[];
	profile: string;
	env: NodeJS.ProcessEnv;
	cwd: string;
}

/** Probe macOS Seatbelt availability (`/usr/bin/sandbox-exec`). */
export function probeMacosSeatbelt(sandboxExecPath: string = DEFAULT_SANDBOX_EXEC_PATH): MacosProbeResult {
	if (process.platform !== "darwin") {
		return {
			kind: "unavailable",
			reason: `macOS Seatbelt backend is not supported on platform "${process.platform}"`,
		};
	}
	try {
		fs.accessSync(sandboxExecPath, fs.constants.X_OK);
		return { kind: "available", sandboxExecPath };
	} catch {
		return { kind: "unavailable", reason: `sandbox-exec not found or not executable at ${sandboxExecPath}` };
	}
}

/** Escape a string literal for Seatbelt Profile Language (SBPL) double-quoted strings. */
export function escapeSbplString(value: string): string {
	return value
		.replaceAll("\0", "")
		.replaceAll("\\", "\\\\")
		.replaceAll('"', '\\"')
		.replaceAll("\n", "\\n")
		.replaceAll("\r", "\\r")
		.replaceAll("\t", "\\t");
}

const MACOS_PRIVATE_ALIASES: ReadonlyArray<readonly [string, string]> = [
	["/tmp", "/private/tmp"],
	["/var", "/private/var"],
	["/etc", "/private/etc"],
];

/**
 * Resolve both lexical and canonical real paths, plus macOS `/tmp`, `/var`, `/etc` <->
 * `/private/{tmp,var,etc}` symlink pairs so Seatbelt rules cannot be bypassed via symlinks.
 */
export function canonicalizeMacosPaths(target: string): string[] {
	const normalized = path.posix.normalize(target);
	const resolved = path.resolve(target);
	const real = realpathOr(resolved);
	const variants = new Set<string>([normalized, resolved, real]);

	for (const candidate of [...variants]) {
		for (const [shortPrefix, privatePrefix] of MACOS_PRIVATE_ALIASES) {
			if (candidate === shortPrefix || candidate.startsWith(`${shortPrefix}/`)) {
				variants.add(`${privatePrefix}${candidate.slice(shortPrefix.length)}`);
			}
			if (candidate === privatePrefix || candidate.startsWith(`${privatePrefix}/`)) {
				variants.add(`${shortPrefix}${candidate.slice(privatePrefix.length)}`);
			}
		}
	}
	return [...variants].sort();
}

function expandPathSet(paths: readonly string[], canonicalize: (target: string) => string[]): string[] {
	const out = new Set<string>();
	for (const raw of paths) {
		for (const expanded of canonicalize(raw)) {
			out.add(expanded);
		}
	}
	return [...out].sort();
}

/** Generate a deterministic SBPL policy enforcing network proxy + filesystem isolation. */
export function generateSeatbeltProfile(options: MacosSeatbeltProfileOptions): string {
	const { config, httpPort, socksPort, sessionTmpDir } = options;
	const canonicalize = options.canonicalizePath ?? canonicalizeMacosPaths;
	const maskedFiles = options.maskedFiles ?? [];

	const lines: string[] = ["(version 1)", "(allow default)"];

	if (!config.allowAppleEvents) {
		lines.push("(deny appleevent-send)");
	}

	// Network isolation: deny all, then allow local proxy ports and explicit sockets.
	lines.push("(deny network*)");
	lines.push(`(allow network-outbound (remote ip "localhost:${httpPort}") (remote ip "localhost:${socksPort}"))`);

	if (config.network.allowLocalBinding) {
		lines.push('(allow network-bind (local ip "localhost:*"))');
		lines.push('(allow network-inbound (local ip "localhost:*"))');
		lines.push('(allow network-outbound (remote ip "localhost:*"))');
	}

	if (config.network.allowAllUnixSockets) {
		lines.push("(allow network* (local unix))");
		lines.push("(allow network-outbound (remote unix))");
	} else {
		for (const sock of expandPathSet(config.network.allowUnixSockets, canonicalize)) {
			lines.push(`(allow network-outbound (remote unix-socket (path-literal "${escapeSbplString(sock)}")))`);
		}
	}

	if (config.network.enableWeakerNetworkIsolation) {
		lines.push('(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))');
		lines.push('(allow network-outbound (remote unix-socket (path-literal "/var/run/mDNSResponder")))');
	}

	for (const machName of [...new Set(config.network.allowMachLookup)].sort()) {
		lines.push(`(allow mach-lookup (global-name "${escapeSbplString(machName)}"))`);
	}

	if (!config.filesystem.disabled) {
		// Writes: deny all -> allowWrite -> denyWrite (last-match-wins keeps deny > allow)
		lines.push("(deny file-write*)");
		lines.push('(allow file-write* (literal "/dev/null"))');
		lines.push('(allow file-write* (literal "/dev/tty"))');
		lines.push('(allow file-write* (literal "/dev/zero"))');

		const allowWrites = expandPathSet([...config.filesystem.allowWrite, sessionTmpDir], canonicalize);
		for (const p of allowWrites) {
			lines.push(`(allow file-write* (subpath "${escapeSbplString(p)}"))`);
		}

		const denyWrites = expandPathSet(config.filesystem.denyWrite, canonicalize);
		for (const p of denyWrites) {
			lines.push(`(deny file-write* (subpath "${escapeSbplString(p)}"))`);
		}

		// Reads: denyRead (plus real paths of masked/denied credential files) -> allowRead carve-outs
		const denyReadRaw = [...config.filesystem.denyRead, ...maskedFiles.map((m) => m.realPath)];
		const denyReads = expandPathSet(denyReadRaw, canonicalize);
		for (const p of denyReads) {
			lines.push(`(deny file-read-data (subpath "${escapeSbplString(p)}"))`);
		}

		const allowReads = expandPathSet(config.filesystem.allowRead, canonicalize);
		for (const p of allowReads) {
			lines.push(`(allow file-read* (subpath "${escapeSbplString(p)}"))`);
		}

		const maskedReadPaths = expandPathSet(
			maskedFiles.filter((m) => m.mode === "mask" && m.maskedPath).map((m) => m.maskedPath),
			canonicalize,
		);
		for (const p of maskedReadPaths) {
			lines.push(`(allow file-read* (literal "${escapeSbplString(p)}"))`);
		}
	}

	return `${lines.join("\n")}\n`;
}

export function buildMacosSeatbeltInvocation(options: MacosSeatbeltBuildOptions): MacosSeatbeltInvocation {
	const profile = generateSeatbeltProfile(options);
	const shell = options.shellPath ?? "/bin/bash";
	const httpProxyUrl = `http://127.0.0.1:${options.httpPort}`;
	const socksProxyUrl = `socks5h://127.0.0.1:${options.socksPort}`;
	const noProxy = options.config.network.allowLocalBinding ? "" : "localhost,127.0.0.1";

	const childEnv: NodeJS.ProcessEnv = {
		...options.env,
		TMPDIR: options.sessionTmpDir,
		HTTP_PROXY: httpProxyUrl,
		http_proxy: httpProxyUrl,
		HTTPS_PROXY: httpProxyUrl,
		https_proxy: httpProxyUrl,
		ALL_PROXY: socksProxyUrl,
		all_proxy: socksProxyUrl,
		NO_PROXY: noProxy,
		no_proxy: noProxy,
		...(options.caEnvVars ?? {}),
	};

	return {
		file: options.sandboxExecPath ?? DEFAULT_SANDBOX_EXEC_PATH,
		args: ["-p", profile, shell, "-c", options.command],
		profile,
		env: childEnv,
		cwd: path.resolve(options.cwd),
	};
}
