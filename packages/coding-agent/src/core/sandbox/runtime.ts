/**
 * Session lifecycle manager for the OS Sandbox (Phase 1 & Phase 2).
 *
 * Coordinates config resolution, backend capability probing (`bwrap` on Linux,
 * Seatbelt on macOS), lazy EgressProxy + EphemeralTlsCa + PhantomCredentialStore
 * startup, `BashOperations` wrapping, `prepareCommandSpawn` for background shells
 * and monitors, violation tracking, and clean shutdown (`dispose()`).
 */

import { spawn } from "node:child_process";
import type { LookupAddress } from "node:dns";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { sharedSlot } from "../../extensions/_shared/seams/shared-slot.ts";
import { waitForChildProcess } from "../../process/child-process.ts";
import {
	getShellConfig,
	getShellEnv,
	killProcessTree,
	trackDetachedChildPid,
	untrackDetachedChildPid,
} from "../../process/shell.ts";
import type { BashOperations } from "../tools/shell/bash.ts";
import {
	isCommandExcluded,
	type ResolvedSandboxConfig,
	resolveSandboxConfig,
	type SandboxConfig,
	type SandboxLayerInput,
	type SandboxLocks,
} from "./config.ts";
import { type MaskedFileBinding, PhantomCredentialStore } from "./credentials.ts";
import { EgressProxy, type EgressProxyEndpoint, type SandboxViolation } from "./egress-proxy.ts";
import {
	buildLinuxBwrapInvocation,
	buildSeccompSocketFilter,
	probeLinuxBwrap,
	SANDBOX_MOUNT_RUN_DIR,
} from "./linux-bwrap.ts";
import { buildMacosSeatbeltInvocation, probeMacosSeatbelt } from "./macos-seatbelt.ts";
import { EphemeralTlsCa } from "./tls-ca.ts";

const MAX_VIOLATIONS = 50;

export class SandboxUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SandboxUnavailableError";
	}
}

export type SandboxBackendKind = "linux-bwrap" | "macos-seatbelt" | "none";

export interface SandboxStatus {
	enabled: boolean;
	active: boolean;
	backend: SandboxBackendKind;
	unavailableReason?: string | undefined;
	failIfUnavailable: boolean;
	allowUnsandboxedCommands: boolean;
	locks: SandboxLocks;
	config: SandboxConfig;
	proxyEndpoint?: EgressProxyEndpoint | undefined;
	caCertPath?: string | undefined;
	violationCount: number;
	lastViolation?: SandboxViolation | undefined;
	diagnostics: string[];
}

export interface PreparedSpawn {
	sandboxed: boolean;
	file: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	seccompFilterPath?: string | undefined;
}

export interface PrepareSpawnOptions {
	/** Set true only when caller attaches `seccompFilterPath` as fd 3 in `stdio`. */
	supportsSeccompFd?: boolean;
}

export interface SandboxRuntimeOptions {
	cwd: string;
	home?: string;
	env?: NodeJS.ProcessEnv;
	shellPath?: string;
	additionalDirectories?: readonly string[];
	includeProject?: boolean;
	layers?: readonly SandboxLayerInput[];
	configOverride?: ResolvedSandboxConfig;
	platform?: NodeJS.Platform;
	/** Explicit CA bundle for upstream TLS verification (for loopback tests; `rejectUnauthorized` remains `true`). */
	upstreamCaPem?: string | string[];
	/** Optional DNS resolver override for deterministic tests. */
	dnsLookup?: (host: string) => Promise<LookupAddress[]>;
}

const sandboxRuntimeSlot = sharedSlot<SandboxRuntime>("sandbox-runtime");

export function getActiveSandboxRuntime(): SandboxRuntime | undefined {
	return sandboxRuntimeSlot.get();
}

export function setActiveSandboxRuntime(runtime: SandboxRuntime | undefined): void {
	sandboxRuntimeSlot.set(runtime);
}

type BackendHandle =
	| { kind: "linux-bwrap"; bwrapPath: string; socatPath: string }
	| { kind: "macos-seatbelt"; sandboxExecPath: string }
	| { kind: "unavailable"; reason: string };

export class SandboxRuntime {
	private readonly options: SandboxRuntimeOptions;
	private readonly platform: NodeJS.Platform;
	private readonly resolved: ResolvedSandboxConfig;
	private enabled: boolean;
	private started = false;
	private startPromise: Promise<void> | undefined;
	private backend: BackendHandle | undefined;
	private runDir: string | undefined;
	private sessionTmpDir: string | undefined;
	private seccompFilterPath: string | undefined;
	private proxy: EgressProxy | undefined;
	private tlsCa: EphemeralTlsCa | undefined;
	private credentialStore: PhantomCredentialStore | undefined;
	private maskedFiles: MaskedFileBinding[] = [];
	private readonly violations: SandboxViolation[] = [];
	private warnedUnavailable = false;
	private exitCleanupRegistered = false;

	private readonly onProcessExit = () => {
		this.cleanupDirsSync();
	};

	constructor(options: SandboxRuntimeOptions) {
		this.options = options;
		this.platform = options.platform ?? process.platform;
		this.resolved =
			options.configOverride ??
			resolveSandboxConfig({
				cwd: options.cwd,
				home: options.home,
				env: options.env,
				additionalDirectories: options.additionalDirectories,
				includeProject: options.includeProject,
				layers: options.layers,
				platform: this.platform,
			});
		this.enabled = this.resolved.config.enabled;
	}

	private recordViolation(violation: SandboxViolation): void {
		this.violations.push(violation);
		if (this.violations.length > MAX_VIOLATIONS) {
			this.violations.splice(0, this.violations.length - MAX_VIOLATIONS);
		}
	}

	private probeBackend(): BackendHandle {
		if (this.backend) return this.backend;
		if (this.platform === "linux") {
			const res = probeLinuxBwrap(this.resolved.config.bwrapPath, this.resolved.config.socatPath);
			this.backend =
				res.kind === "available"
					? { kind: "linux-bwrap", bwrapPath: res.bwrapPath, socatPath: res.socatPath }
					: { kind: "unavailable", reason: res.reason };
			return this.backend;
		}
		if (this.platform === "darwin") {
			const res = probeMacosSeatbelt();
			this.backend =
				res.kind === "available"
					? { kind: "macos-seatbelt", sandboxExecPath: res.sandboxExecPath }
					: { kind: "unavailable", reason: res.reason };
			return this.backend;
		}
		this.backend = {
			kind: "unavailable",
			reason: `OS sandbox is not supported on platform "${this.platform}"`,
		};
		return this.backend;
	}

	private cleanupDirsSync(): void {
		if (!this.runDir) return;
		const dir = this.runDir;
		this.runDir = undefined;
		this.sessionTmpDir = undefined;
		const stub = path.join(dir, "unreadable-stub");
		try {
			if (fs.existsSync(stub)) fs.chmodSync(stub, 0o600);
		} catch {
			// ignore
		}
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// ignore
		}
	}

	async ensureStarted(): Promise<void> {
		if (this.started) return;
		if (this.startPromise) return this.startPromise;
		this.startPromise = this.doStart();
		try {
			await this.startPromise;
		} catch (error) {
			// A partial start holds a run directory (masked credential files included) and maybe a proxy: a retry would
			// make another run directory and the exit hook only knows the last one.
			await this.teardown();
			throw error;
		} finally {
			this.startPromise = undefined;
		}
	}

	private async doStart(): Promise<void> {
		const backend = this.probeBackend();
		if (backend.kind === "unavailable") {
			if (this.resolved.config.failIfUnavailable) {
				throw new SandboxUnavailableError(`OS sandbox unavailable (failIfUnavailable=true): ${backend.reason}`);
			}
			if (!this.warnedUnavailable) {
				this.warnedUnavailable = true;
				console.warn(`nycode: OS sandbox unavailable, running unsandboxed (${backend.reason})`);
			}
			this.started = true;
			return;
		}

		const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-sbx-"));
		fs.chmodSync(runDir, 0o700);
		const sessionTmpDir = path.join(runDir, "tmp");
		fs.mkdirSync(sessionTmpDir, { mode: 0o700 });
		this.runDir = runDir;
		this.sessionTmpDir = sessionTmpDir;

		if (!this.exitCleanupRegistered) {
			this.exitCleanupRegistered = true;
			process.once("exit", this.onProcessExit);
		}

		const config = this.resolved.config;
		const credentialStore = new PhantomCredentialStore(config.credentials, runDir);
		this.credentialStore = credentialStore;
		this.maskedFiles = credentialStore.materializeMaskedFiles();

		const tlsEnabled = config.network.tlsTerminate?.enabled ?? credentialStore.hasAnyMaskRules();
		if (tlsEnabled) {
			this.tlsCa = EphemeralTlsCa.create(runDir, config.network.tlsTerminate);
		}

		const effectiveNetwork = tlsEnabled
			? {
					...config.network,
					tlsTerminate: {
						...config.network.tlsTerminate,
						enabled: true,
					},
				}
			: config.network;

		const transport =
			backend.kind === "linux-bwrap"
				? ({
						kind: "uds",
						httpSocketPath: path.join(runDir, "http.sock"),
						socksSocketPath: path.join(runDir, "socks.sock"),
					} as const)
				: ({
						kind: "tcp",
						host: "127.0.0.1",
						httpPort: config.network.httpProxyPort ?? 0,
						socksPort: config.network.socksProxyPort ?? 0,
					} as const);

		this.proxy = new EgressProxy({
			network: effectiveNetwork,
			credentials: credentialStore,
			tlsCa: this.tlsCa,
			allowPlaintextInject: config.credentials.allowPlaintextInject,
			transport,
			onViolation: (v) => this.recordViolation(v),
			upstreamCaPem: this.options.upstreamCaPem,
			dnsLookup: this.options.dnsLookup,
		});
		await this.proxy.start();

		if (backend.kind === "linux-bwrap" && config.enableSeccomp) {
			const bpf = buildSeccompSocketFilter(process.arch);
			if (bpf) {
				const bpfPath = path.join(runDir, "seccomp.bpf");
				fs.writeFileSync(bpfPath, bpf, { mode: 0o600 });
				this.seccompFilterPath = bpfPath;
			}
		}

		this.started = true;
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	setEnabled(next: boolean): { ok: true; enabled: boolean } | { ok: false; reason: string } {
		if (!next && this.resolved.locks.enabledLocked) {
			return {
				ok: false,
				reason: "Cannot disable sandbox: locked enabled by managed settings or --settings",
			};
		}
		this.enabled = next;
		return { ok: true, enabled: this.enabled };
	}

	getConfig(): SandboxConfig {
		return this.resolved.config;
	}

	getLocks(): SandboxLocks {
		return this.resolved.locks;
	}

	getViolations(): readonly SandboxViolation[] {
		return this.violations;
	}

	getProxyEndpoint(): EgressProxyEndpoint | undefined {
		return this.proxy?.getEndpoint();
	}

	getCaCertPath(): string | undefined {
		return this.tlsCa?.getCertPath();
	}

	getCredentialStore(): PhantomCredentialStore | undefined {
		return this.credentialStore;
	}

	getStatus(): SandboxStatus {
		const backend = this.backend ?? (this.enabled ? this.probeBackend() : undefined);
		const backendKind: SandboxBackendKind =
			backend?.kind === "linux-bwrap" || backend?.kind === "macos-seatbelt" ? backend.kind : "none";
		return {
			enabled: this.enabled,
			active: this.enabled && this.started && backendKind !== "none",
			backend: backendKind,
			unavailableReason: backend?.kind === "unavailable" ? backend.reason : undefined,
			failIfUnavailable: this.resolved.config.failIfUnavailable,
			allowUnsandboxedCommands: this.resolved.config.allowUnsandboxedCommands,
			locks: this.resolved.locks,
			config: this.resolved.config,
			proxyEndpoint: this.proxy?.getEndpoint(),
			caCertPath: this.tlsCa?.getCertPath(),
			violationCount: this.violations.length,
			lastViolation: this.violations.at(-1),
			diagnostics: [...this.resolved.diagnostics],
		};
	}

	async prepareCommandSpawn(
		command: string,
		cwd: string,
		env?: NodeJS.ProcessEnv,
		prepareOpts?: PrepareSpawnOptions,
	): Promise<PreparedSpawn> {
		const shellCfg = getShellConfig(this.options.shellPath);
		const baseEnv = env ?? getShellEnv();

		if (!this.enabled) {
			return {
				sandboxed: false,
				file: shellCfg.shell,
				args: [...shellCfg.args, command],
				cwd,
				env: baseEnv,
			};
		}

		if (
			this.resolved.config.allowUnsandboxedCommands &&
			isCommandExcluded(command, this.resolved.config.excludedCommands)
		) {
			return {
				sandboxed: false,
				file: shellCfg.shell,
				args: [...shellCfg.args, command],
				cwd,
				env: baseEnv,
			};
		}

		await this.ensureStarted();
		const backend = this.backend;
		if (!backend || backend.kind === "unavailable" || !this.runDir || !this.sessionTmpDir || !this.proxy) {
			return {
				sandboxed: false,
				file: shellCfg.shell,
				args: [...shellCfg.args, command],
				cwd,
				env: baseEnv,
			};
		}

		const childEnv = this.credentialStore ? this.credentialStore.prepareChildEnv(baseEnv) : { ...baseEnv };
		const endpoint = this.proxy.getEndpoint();
		if (!endpoint) {
			throw new SandboxUnavailableError("Sandbox egress proxy is not listening");
		}

		if (backend.kind === "linux-bwrap" && endpoint.kind === "uds") {
			const useSeccomp = prepareOpts?.supportsSeccompFd === true && this.seccompFilterPath !== undefined;
			const caEnvVars = this.tlsCa ? this.tlsCa.getCaEnvVars(`${SANDBOX_MOUNT_RUN_DIR}/ca.pem`) : undefined;
			const inv = buildLinuxBwrapInvocation({
				config: this.resolved.config,
				bwrapPath: backend.bwrapPath,
				socatPath: backend.socatPath,
				command,
				cwd,
				home: this.options.home,
				env: childEnv,
				runDir: this.runDir,
				sessionTmpDir: this.sessionTmpDir,
				httpSocketPath: endpoint.httpSocketPath,
				socksSocketPath: endpoint.socksSocketPath,
				maskedFiles: this.maskedFiles,
				caCertPath: this.tlsCa?.getCertPath(),
				caEnvVars,
				shellPath: shellCfg.shell,
				seccompFd: useSeccomp ? 3 : undefined,
			});
			return {
				sandboxed: true,
				file: inv.file,
				args: inv.args,
				cwd: inv.cwd,
				env: inv.env,
				...(useSeccomp ? { seccompFilterPath: this.seccompFilterPath } : {}),
			};
		}

		if (backend.kind === "macos-seatbelt" && endpoint.kind === "tcp") {
			const caEnvVars = this.tlsCa ? this.tlsCa.getCaEnvVars(this.tlsCa.getCertPath()) : undefined;
			const inv = buildMacosSeatbeltInvocation({
				config: this.resolved.config,
				sandboxExecPath: backend.sandboxExecPath,
				httpPort: endpoint.httpPort,
				socksPort: endpoint.socksPort,
				sessionTmpDir: this.sessionTmpDir,
				maskedFiles: this.maskedFiles,
				command,
				cwd,
				env: childEnv,
				caEnvVars,
				shellPath: shellCfg.shell,
			});
			return {
				sandboxed: true,
				file: inv.file,
				args: inv.args,
				cwd: inv.cwd,
				env: inv.env,
			};
		}

		return {
			sandboxed: false,
			file: shellCfg.shell,
			args: [...shellCfg.args, command],
			cwd,
			env: baseEnv,
		};
	}

	/** Wrap a `BashOperations` backend so commands execute inside the OS sandbox when enabled. */
	wrapBashOperations(ops: BashOperations): BashOperations {
		return {
			exec: async (command, cwd, execOptions) => {
				if (!this.enabled) {
					return ops.exec(command, cwd, execOptions);
				}
				if (execOptions.signal?.aborted) {
					throw new Error("aborted");
				}

				const prepared = await this.prepareCommandSpawn(command, cwd, execOptions.env, {
					supportsSeccompFd: true,
				});
				if (!prepared.sandboxed) {
					return ops.exec(command, cwd, execOptions);
				}

				const timeoutMs =
					execOptions.timeout !== undefined && Number.isFinite(execOptions.timeout) && execOptions.timeout > 0
						? execOptions.timeout * 1000
						: undefined;

				let seccompFd: number | undefined;
				let child: ReturnType<typeof spawn>;
				try {
					if (prepared.seccompFilterPath) {
						seccompFd = fs.openSync(prepared.seccompFilterPath, "r");
					}
					const stdio: Array<"ignore" | "pipe" | number> =
						seccompFd !== undefined ? ["ignore", "pipe", "pipe", seccompFd] : ["ignore", "pipe", "pipe"];
					child = spawn(prepared.file, prepared.args, {
						cwd: prepared.cwd,
						detached: process.platform !== "win32",
						env: prepared.env,
						stdio,
						windowsHide: true,
					});
				} finally {
					if (seccompFd !== undefined) {
						try {
							fs.closeSync(seccompFd);
						} catch {
							// ignore
						}
					}
				}

				if (child.pid) trackDetachedChildPid(child.pid);
				let timedOut = false;
				let timeoutHandle: NodeJS.Timeout | undefined;
				const onAbort = () => {
					if (child.pid) killProcessTree(child.pid);
				};

				try {
					if (timeoutMs !== undefined) {
						timeoutHandle = setTimeout(() => {
							timedOut = true;
							if (child.pid) killProcessTree(child.pid);
						}, timeoutMs);
					}
					child.stdout?.on("data", execOptions.onData);
					child.stderr?.on("data", execOptions.onData);
					if (execOptions.signal) {
						if (execOptions.signal.aborted) onAbort();
						else execOptions.signal.addEventListener("abort", onAbort, { once: true });
					}
					const exitCode = await waitForChildProcess(child);
					if (execOptions.signal?.aborted) {
						throw new Error("aborted");
					}
					const signalCode = child.signalCode;
					const resolvedExitCode = exitCode ?? (signalCode ? 128 + (os.constants.signals[signalCode] ?? 0) : 1);
					if (timedOut) {
						throw new Error(`timeout:${execOptions.timeout}`);
					}
					return { exitCode: resolvedExitCode };
				} finally {
					if (child.pid) untrackDetachedChildPid(child.pid);
					if (timeoutHandle) clearTimeout(timeoutHandle);
					if (execOptions.signal) execOptions.signal.removeEventListener("abort", onAbort);
				}
			},
		};
	}

	async dispose(): Promise<void> {
		// A start in flight would otherwise set a listening proxy after this teardown and leak it.
		const starting = this.startPromise;
		if (starting) await starting.catch(() => {});
		await this.teardown();
		if (sandboxRuntimeSlot.get() === this) {
			sandboxRuntimeSlot.set(undefined);
		}
	}

	/** Release what a start made: the proxy, the exit hook and the run directory. */
	private async teardown(): Promise<void> {
		if (this.proxy) {
			const proxy = this.proxy;
			this.proxy = undefined;
			await proxy.close();
		}
		if (this.exitCleanupRegistered) {
			this.exitCleanupRegistered = false;
			process.off("exit", this.onProcessExit);
		}
		this.cleanupDirsSync();
		this.tlsCa = undefined;
		this.credentialStore = undefined;
		this.maskedFiles = [];
		this.seccompFilterPath = undefined;
		this.started = false;
	}
}
