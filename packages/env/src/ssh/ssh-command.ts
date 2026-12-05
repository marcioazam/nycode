import { spawn } from "node:child_process";

/** How to reach a machine with the system `ssh`. */
export interface SshTarget {
	/** Host name or `~/.ssh/config` alias. */
	host: string;
	user?: string;
	port?: number;
	identityFile?: string;
	/** Host keys this application trusts; `acceptHostKey` adds to it. */
	knownHostsFile: string;
	/** The name keys are stored under, independent of aliases, ports and jump hosts, e.g. `nycode-env-<env name>`. */
	hostKeyAlias: string;
	/** The `ssh` program; default `ssh`. */
	ssh?: string;
	/** An `ssh` configuration file instead of `~/.ssh/config` (`-F`). */
	configFile?: string;
}

/** The remote host's key is not in `knownHostsFile`; `scanHostKey` shows it so the owner can accept it. */
export class HostKeyUnknownError extends Error {}

/** The remote host's key differs from the one in `knownHostsFile`; it is never accepted automatically. */
export class HostKeyChangedError extends Error {}

/** An `ssh` invocation that failed for another reason, with its exit code and diagnostics. */
export class SshError extends Error {
	readonly exitCode: number | null;
	readonly stderr: string;

	constructor(message: string, exitCode: number | null, stderr: string) {
		super(message);
		this.exitCode = exitCode;
		this.stderr = stderr;
	}
}

/** No leading `-` (it would be read as an `ssh` option) and no whitespace or control characters. */
function checkField(name: string, value: string): void {
	if (value === "" || value.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(value)) {
		throw new Error(`Invalid ${name}: ${JSON.stringify(value)}`);
	}
}

/**
 * A path for an `ssh` option that expands `%` tokens: quoted, with `%` literal. `${` is refused: OpenSSH expands
 * `${VAR}` there, even quoted, and has no escape for it.
 */
function configPath(name: string, path: string): string {
	if (path === "" || /["\x00-\x1f\x7f]|\$\{/.test(path)) throw new Error(`Invalid ${name}: ${JSON.stringify(path)}`);
	return `"${path.replaceAll("%", "%%")}"`;
}

/**
 * Arguments for `ssh` up to the host: no prompts, no forwarding of any kind, no shared connections, no commands from
 * the configuration, no locale forwarding (the remote uses its own), and host keys checked strictly against the
 * application's own file under a fixed alias.
 */
export function sshArguments(
	target: SshTarget,
	strictHostKeys = true,
	knownHostsFile = target.knownHostsFile,
): string[] {
	checkField("host", target.host);
	checkField("host key alias", target.hostKeyAlias);
	if (target.user !== undefined) checkField("user", target.user);
	if (target.port !== undefined && (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535)) {
		throw new Error(`Invalid port: ${target.port}`);
	}
	const option = (setting: string) => ["-o", setting];
	return [
		...(target.configFile === undefined ? [] : ["-F", target.configFile]),
		"-T",
		"-a",
		"-x",
		...option("BatchMode=yes"),
		...option("ClearAllForwardings=yes"),
		...option("ForwardAgent=no"),
		...option("ForwardX11=no"),
		...option("ControlMaster=no"),
		...option("ControlPath=none"),
		...option("RemoteCommand=none"),
		...option("PermitLocalCommand=no"),
		...option("SendEnv=-*"),
		// A host that is down or rebooting fails a connection attempt within 15 s, instead of the system's TCP timeout
		// (about two minutes on Linux); keepalives end an established connection whose host stopped answering.
		...option("ConnectTimeout=15"),
		...option("ServerAliveInterval=15"),
		...option(`StrictHostKeyChecking=${strictHostKeys ? "yes" : "accept-new"}`),
		...option(`UserKnownHostsFile=${configPath("known hosts file", knownHostsFile)}`),
		...option("GlobalKnownHostsFile=none"),
		...option("HashKnownHosts=no"),
		...option(`HostKeyAlias=${target.hostKeyAlias}`),
		...(target.user === undefined ? [] : ["-l", target.user]),
		...(target.port === undefined ? [] : ["-p", String(target.port)]),
		...(target.identityFile === undefined
			? []
			: [
					...option(`IdentityFile=${configPath("identity file", target.identityFile)}`),
					...option("IdentitiesOnly=yes"),
				]),
		"--",
		target.host,
	];
}

/** How long a detection or check over `ssh` may take before it is abandoned. */
const SSH_TIMEOUT_MS = 60_000;

/** Run one remote command over `ssh`, optionally feeding stdin; resolves with stdout, rejects on failure. */
export function runSsh(
	target: SshTarget,
	command: string,
	options: { stdin?: Uint8Array; args?: string[]; timeoutMs?: number } = {},
): Promise<string> {
	return new Promise((resolve, reject) => {
		const args = options.args ?? sshArguments(target);
		const child = spawn(target.ssh ?? "ssh", [...args, command], { stdio: ["pipe", "pipe", "pipe"] });
		const timeoutMs = options.timeoutMs ?? SSH_TIMEOUT_MS;
		const timer = setTimeout(() => {
			child.kill();
			const diagnostics = Buffer.concat(stderr).toString("utf8");
			reject(
				new SshError(
					`ssh ${target.host} did not finish within ${timeoutMs / 1000} s: ${diagnostics.trim()}`,
					null,
					diagnostics,
				),
			);
		}, timeoutMs);
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.stdin.on("error", () => {});
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(new SshError(error.message, null, ""));
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			const output = Buffer.concat(stdout).toString("utf8");
			const diagnostics = Buffer.concat(stderr).toString("utf8");
			if (code === 0) return resolve(output);
			if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(diagnostics)) {
				return reject(
					new HostKeyChangedError(`The host key of ${target.host} changed; remove the old key to continue`),
				);
			}
			if (/Host key verification failed|No .* host key is known/.test(diagnostics)) {
				return reject(new HostKeyUnknownError(`The host key of ${target.host} is not trusted yet`));
			}
			reject(
				new SshError(`ssh ${target.host} failed with exit code ${code}: ${diagnostics.trim()}`, code, diagnostics),
			);
		});
		child.stdin.end(options.stdin ?? new Uint8Array(0));
	});
}
