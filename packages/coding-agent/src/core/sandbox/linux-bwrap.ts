/**
 * Linux OS Sandbox backend using `bubblewrap` (`bwrap`), `socat` UDS network bridge,
 * and optional classic `seccomp-bpf` socket-family filter.
 *
 * Mount order guarantees kernel-enforced precedence:
 *   1. `--ro-bind / /` + `--dev /dev` + `--proc /proc`
 *   2. `--bind <sessionTmpDir> /tmp` (+ `--ro-bind <home> <home>` if `home` lives under `/tmp`)
 *   3. `--bind <allowWrite> <allowWrite>` (shortest-first)
 *   4. `--ro-bind <denyWrite> <denyWrite>` (overrides `allowWrite` for `.git/hooks`, `.nycode`, etc.)
 *   5. `denyRead`: `--tmpfs <dir>` for directories, `--ro-bind <0000-stub> <file>` for files
 *   6. `allowRead`: `--ro-bind <path> <path>` carve-outs inside `denyRead` directories
 *   7. Phase 2 `maskedFiles`: `--ro-bind <maskedFile> <realFile>` (placed last)
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { realpathOr } from "../../extensions/_shared/util/values.ts";
import type { SandboxConfig } from "./config.ts";
import type { MaskedFileBinding } from "./credentials.ts";

export const SANDBOX_MOUNT_RUN_DIR = "/tmp/.nycode-sbx";
export const DEFAULT_INNER_HTTP_PORT = 18080;
export const DEFAULT_INNER_SOCKS_PORT = 18081;

export type LinuxProbeResult =
	| { kind: "available"; bwrapPath: string; socatPath: string }
	| { kind: "unavailable"; reason: string };

export interface LinuxBwrapBuildOptions {
	config: SandboxConfig;
	bwrapPath: string;
	socatPath: string;
	command: string;
	cwd: string;
	home?: string | undefined;
	env: NodeJS.ProcessEnv;
	runDir: string;
	sessionTmpDir: string;
	httpSocketPath: string;
	socksSocketPath: string;
	maskedFiles: readonly MaskedFileBinding[];
	caCertPath?: string | undefined;
	caEnvVars?: Record<string, string> | undefined;
	shellPath?: string | undefined;
	seccompFd?: number | undefined;
}

export interface LinuxBwrapInvocation {
	file: string;
	args: string[];
	env: NodeJS.ProcessEnv;
	cwd: string;
}

function resolveExecutable(explicit: string | undefined, name: string): string | undefined {
	if (explicit) {
		try {
			fs.accessSync(explicit, fs.constants.X_OK);
			return explicit;
		} catch {
			return undefined;
		}
	}
	const searchDirs = (process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin").split(path.delimiter);
	for (const dir of searchDirs) {
		if (!dir) continue;
		const candidate = path.join(dir, name);
		try {
			fs.accessSync(candidate, fs.constants.X_OK);
			return candidate;
		} catch {
			// continue searching
		}
	}
	return undefined;
}

/** Probe host for `bwrap`, `socat`, and unprivileged user/pid/net namespace support. */
export function probeLinuxBwrap(bwrapPath?: string, socatPath?: string): LinuxProbeResult {
	if (process.platform !== "linux") {
		return { kind: "unavailable", reason: `Linux bwrap backend is not supported on platform "${process.platform}"` };
	}
	const resolvedBwrap = resolveExecutable(bwrapPath, "bwrap");
	if (!resolvedBwrap) {
		return {
			kind: "unavailable",
			reason: bwrapPath
				? `Configured bwrap binary not executable: ${bwrapPath}`
				: "bubblewrap (bwrap) not found in PATH",
		};
	}
	const resolvedSocat = resolveExecutable(socatPath, "socat");
	if (!resolvedSocat) {
		return {
			kind: "unavailable",
			reason: socatPath ? `Configured socat binary not executable: ${socatPath}` : "socat not found in PATH",
		};
	}

	const probe = spawnSync(
		resolvedBwrap,
		["--ro-bind", "/", "/", "--unshare-user", "--unshare-pid", "--unshare-net", "--", "/bin/true"],
		{ timeout: 2000, stdio: "ignore" },
	);
	if (probe.error) {
		return { kind: "unavailable", reason: `bwrap probe failed: ${probe.error.message}` };
	}
	if (probe.status !== 0) {
		return {
			kind: "unavailable",
			reason: `bwrap unprivileged namespace probe exited with code ${probe.status ?? "null"} (user namespaces may be disabled)`,
		};
	}
	return { kind: "available", bwrapPath: resolvedBwrap, socatPath: resolvedSocat };
}

/**
 * Classic Linux `seccomp-bpf` filter blocking `socket()` for `AF_NETLINK` (16),
 * `AF_PACKET` (17), and `AF_VSOCK` (40) with `EPERM`, while allowing `AF_INET`,
 * `AF_INET6`, `AF_UNIX`, and all other syscalls.
 */
export function buildSeccompSocketFilter(arch: string = process.arch): Buffer | undefined {
	let auditArch: number;
	let socketSyscallNr: number;
	if (arch === "x64") {
		auditArch = 0xc000003e; // AUDIT_ARCH_X86_64
		socketSyscallNr = 41; // __NR_socket
	} else if (arch === "arm64") {
		auditArch = 0xc00000b7; // AUDIT_ARCH_AARCH64
		socketSyscallNr = 198; // __NR_socket
	} else {
		return undefined;
	}

	const BPF_LD_W_ABS = 0x20;
	const BPF_JMP_JEQ_K = 0x15;
	const BPF_RET_K = 0x06;
	const SECCOMP_RET_ALLOW = 0x7fff0000;
	const SECCOMP_RET_EPERM = 0x00050001; // SECCOMP_RET_ERRNO | EPERM(1)

	const instructions: Array<[number, number, number, number]> = [
		[BPF_LD_W_ABS, 0, 0, 4], // load seccomp_data.arch
		[BPF_JMP_JEQ_K, 1, 0, auditArch], // if arch matches, jump to nr load
		[BPF_RET_K, 0, 0, SECCOMP_RET_ALLOW], // foreign arch: allow
		[BPF_LD_W_ABS, 0, 0, 0], // load seccomp_data.nr
		[BPF_JMP_JEQ_K, 0, 5, socketSyscallNr], // if socket(), inspect domain; else allow
		[BPF_LD_W_ABS, 0, 0, 16], // load args[0] (domain)
		[BPF_JMP_JEQ_K, 2, 0, 16], // AF_NETLINK -> EPERM
		[BPF_JMP_JEQ_K, 1, 0, 17], // AF_PACKET -> EPERM
		[BPF_JMP_JEQ_K, 0, 1, 40], // AF_VSOCK -> EPERM, else allow
		[BPF_RET_K, 0, 0, SECCOMP_RET_EPERM],
		[BPF_RET_K, 0, 0, SECCOMP_RET_ALLOW],
	];

	const buf = Buffer.alloc(instructions.length * 8);
	for (const [i, [code, jt, jf, k]] of instructions.entries()) {
		const off = i * 8;
		buf.writeUInt16LE(code, off);
		buf.writeUInt8(jt, off + 2);
		buf.writeUInt8(jf, off + 3);
		buf.writeUInt32LE(k >>> 0, off + 4);
	}
	return buf;
}

function statSafe(target: string): fs.Stats | undefined {
	try {
		return fs.statSync(target);
	} catch {
		return undefined;
	}
}

function ensureUnreadableStub(runDir: string): string {
	const stubPath = path.join(runDir, "unreadable-stub");
	if (!fs.existsSync(stubPath)) {
		fs.writeFileSync(stubPath, "", { mode: 0o600 });
	}
	fs.chmodSync(stubPath, 0o000);
	return stubPath;
}

function isUnderAnyDir(target: string, dirs: ReadonlySet<string>): boolean {
	for (const dir of dirs) {
		if (target !== dir && target.startsWith(`${dir}/`)) return true;
	}
	return false;
}

function expandRealAndLexical(paths: readonly string[]): string[] {
	const out = new Set<string>();
	for (const p of paths) {
		const resolved = path.resolve(p);
		out.add(resolved);
		const real = realpathOr(resolved);
		out.add(real);
	}
	return [...out];
}

function buildBridgeWrapperScript(httpPort: number, socksPort: number): string {
	const hexPort = httpPort.toString(16).toUpperCase().padStart(4, "0");
	return [
		`"$1" TCP-LISTEN:${httpPort},bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:${SANDBOX_MOUNT_RUN_DIR}/http.sock </dev/null >/dev/null 2>&1 &`,
		`"$1" TCP-LISTEN:${socksPort},bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:${SANDBOX_MOUNT_RUN_DIR}/socks.sock </dev/null >/dev/null 2>&1 &`,
		`for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do`,
		`  grep -q ":${hexPort} .* 0A " /proc/net/tcp 2>/dev/null && break`,
		`  sleep 0.01`,
		`done`,
		`exec "$2" -c "$3"`,
	].join("\n");
}

export function buildLinuxBwrapInvocation(options: LinuxBwrapBuildOptions): LinuxBwrapInvocation {
	const { config } = options;
	const realCwd = realpathOr(options.cwd);
	const realHome = realpathOr(options.home ?? os.homedir());
	const realTmp = realpathOr(options.sessionTmpDir);
	const httpPort = config.network.httpProxyPort ?? DEFAULT_INNER_HTTP_PORT;
	const socksPort = config.network.socksProxyPort ?? DEFAULT_INNER_SOCKS_PORT;
	const shell = options.shellPath ?? "/bin/bash";

	const args: string[] = ["--die-with-parent", "--unshare-user", "--unshare-pid", "--unshare-net"];

	if (config.filesystem.disabled) {
		args.push("--bind", "/", "/", "--dev", "/dev", "--proc", "/proc");
	} else {
		const stubPath = ensureUnreadableStub(options.runDir);
		args.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc");
		args.push("--bind", realTmp, "/tmp");

		// If HOME lives inside /tmp (e.g. vitest isolated HOME), keep it visible read-only
		// just like /home/<user> on a normal host, while leaving the rest of /tmp isolated.
		if (realHome.startsWith("/tmp/") && statSafe(realHome)?.isDirectory()) {
			args.push("--ro-bind", realHome, realHome);
		}

		// 1. Writable binds (shortest-first so parent mounts never clobber children)
		const allowWrite = expandRealAndLexical(config.filesystem.allowWrite)
			.filter((p) => p !== "/tmp" && p !== realTmp && statSafe(p) !== undefined)
			.sort((a, b) => a.length - b.length);
		for (const p of allowWrite) {
			args.push("--bind", p, p);
		}

		// 2. Read-only denyWrite overlays AFTER allowWrite
		const denyWrite = expandRealAndLexical(config.filesystem.denyWrite)
			.filter((p) => statSafe(p) !== undefined)
			.sort((a, b) => a.length - b.length);
		for (const p of denyWrite) {
			args.push("--ro-bind", p, p);
		}

		// 3. denyRead: --tmpfs for directories, 0000 stub for regular files
		const maskedPaths = new Set(
			options.maskedFiles.filter((m) => m.mode === "mask").map((m) => realpathOr(m.realPath)),
		);
		const denyReadDirs = new Set<string>();
		const denyReadFiles: string[] = [];
		for (const p of expandRealAndLexical(config.filesystem.denyRead).sort((a, b) => a.length - b.length)) {
			const st = statSafe(p);
			if (!st) continue;
			if (st.isDirectory()) {
				denyReadDirs.add(p);
			} else if (st.isFile() && !maskedPaths.has(p)) {
				denyReadFiles.push(p);
			}
		}
		for (const dir of denyReadDirs) {
			args.push("--tmpfs", dir);
		}
		for (const file of denyReadFiles) {
			if (isUnderAnyDir(file, denyReadDirs)) continue;
			args.push("--ro-bind", stubPath, file);
		}

		// 4. allowRead carve-outs AFTER denyRead --tmpfs
		const allowRead = expandRealAndLexical(config.filesystem.allowRead)
			.filter((p) => statSafe(p) !== undefined)
			.sort((a, b) => a.length - b.length);
		for (const p of allowRead) {
			args.push("--ro-bind", p, p);
		}

		// 5. Phase 2 masked credential files placed last
		for (const binding of options.maskedFiles) {
			const target = realpathOr(binding.realPath);
			if (!statSafe(target)) continue;
			if (binding.mode === "deny") {
				args.push("--ro-bind", stubPath, target);
			} else if (statSafe(binding.maskedPath)) {
				args.push("--ro-bind", binding.maskedPath, target);
			}
		}
	}

	// Mount only the proxy sockets and optional public CA cert inside /tmp/.nycode-sbx.
	args.push("--tmpfs", SANDBOX_MOUNT_RUN_DIR);
	args.push("--bind", options.httpSocketPath, `${SANDBOX_MOUNT_RUN_DIR}/http.sock`);
	args.push("--bind", options.socksSocketPath, `${SANDBOX_MOUNT_RUN_DIR}/socks.sock`);
	if (options.caCertPath && statSafe(options.caCertPath)) {
		args.push("--ro-bind", options.caCertPath, `${SANDBOX_MOUNT_RUN_DIR}/ca.pem`);
	}

	if (!config.network.allowAllUnixSockets) {
		for (const sockPath of config.network.allowUnixSockets) {
			const realSock = realpathOr(sockPath);
			if (statSafe(realSock)) args.push("--bind", realSock, realSock);
		}
	}

	if (options.seccompFd !== undefined) {
		args.push("--seccomp", String(options.seccompFd));
	}

	args.push("--chdir", realCwd);
	args.push(
		"--",
		"/bin/sh",
		"-c",
		buildBridgeWrapperScript(httpPort, socksPort),
		"nycode-sbx-bridge",
		options.socatPath,
		shell,
		options.command,
	);

	const httpProxyUrl = `http://127.0.0.1:${httpPort}`;
	const socksProxyUrl = `socks5h://127.0.0.1:${socksPort}`;
	const noProxy = config.network.allowLocalBinding ? "" : "localhost,127.0.0.1";

	const childEnv: NodeJS.ProcessEnv = {
		...options.env,
		TMPDIR: "/tmp",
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
		file: options.bwrapPath,
		args,
		env: childEnv,
		cwd: realCwd,
	};
}
