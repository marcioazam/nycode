import { Connection, type ConnectionOptions } from "../connection/connection.ts";
import { deployDaemon, packagedDaemon } from "./daemon-deployment.ts";
import { detectPlatform, type RemotePlatform } from "./remote-platform.ts";
import { quotePosix, quotePowerShell } from "./remote-shell-quoting.ts";
import { runSsh, SshError, type SshTarget, sshArguments } from "./ssh-command.ts";

/** Options for `sshConnection` and `connectSsh`: the target, plus the binary to deploy (default: the one this package ships). */
export interface SshConnectOptions extends SshTarget {
	binary?: string;
	/**
	 * POSIX: start the daemon through the user's login shell (`$SHELL -l`), so commands see the environment of
	 * `~/.profile` and similar files. Off by default: `ssh` runs commands without a login shell.
	 */
	loginShell?: boolean;
	onLog?: ConnectionOptions["onLog"];
}

/** The remote command that starts the daemon at `file`, before the `serve` arguments. */
function launchCommand(remote: RemotePlatform, file: string, loginShell: boolean): string {
	if (remote.platform === "windows") {
		// PowerShell runs a quoted path only with the call operator.
		if (remote.shell === "powershell") return `& ${quotePowerShell(file)}`;
		// cmd.exe /c strips outer quotes when metacharacters like `&` appear inside them and expands `%VAR%` even
		// inside double quotes. Launch through PowerShell with the path base64-encoded so cmd.exe never sees any
		// path characters while PowerShell still forwards the trailing `serve --token ...` arguments.
		const encoded = Buffer.from(file, "utf8").toString("base64");
		return `powershell -NoProfile -NonInteractive -Command "& ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))"`;
	}
	// `$0` is the daemon, `"$@"` its arguments; `$SHELL` is the login shell's own name for itself.
	if (loginShell) return `exec "$SHELL" -lc 'exec "$0" "$@"' ${quotePosix(file)}`;
	return quotePosix(file);
}

/** Arguments a Windows shell takes unquoted: cmd.exe and PowerShell quote differently, so others are refused. */
const WINDOWS_ARGUMENT = /^[A-Za-z0-9._:/=@+-]+$/;

/**
 * Run the daemon at `file` (as `deployDaemon` answered) once with `args` over `ssh`, `stdin` on its standard input, as
 * the daemon starts for a connection (through the login shell with `loginShell`). Resolves with its stdout; rejects
 * like the deployment, with its stderr in an `SshError`. For one-shot commands such as `nycode-env install`; on Windows the
 * arguments must be plain words (letters, digits and `._:/=@+-`).
 */
export function runDaemon(
	target: SshConnectOptions,
	remote: RemotePlatform,
	file: string,
	args: readonly string[],
	options: { stdin?: string; timeoutMs?: number } = {},
): Promise<string> {
	if (remote.platform === "windows" && !args.every((arg) => WINDOWS_ARGUMENT.test(arg)))
		return Promise.reject(new SshError("Arguments must be plain words on Windows", null, ""));
	const quoted = remote.platform === "windows" ? args : args.map(quotePosix);
	return runSsh(target, [launchCommand(remote, file, target.loginShell === true), ...quoted].join(" "), {
		...(options.stdin === undefined ? {} : { stdin: Buffer.from(options.stdin) }),
		...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
	});
}

/** What an SSH connection learned about its remote system, and the daemon it verified last. */
type SshState = { remote: RemotePlatform | undefined; verified: string | undefined };

/** A `Connection` whose every start detects the remote system (once), verifies or deploys the daemon, then starts it. */
function sshConnectionFor(options: SshConnectOptions, state: SshState): Connection {
	return new Connection({
		command: async () => {
			if (state.remote === undefined) {
				const remote = await detectPlatform(options);
				for (const warning of remote.warnings) options.onLog?.(`${warning}\n`);
				state.remote = remote;
			}
			// A deployment that just verified the binary counts for the first start.
			const file =
				state.verified ??
				(await deployDaemon(options, state.remote, options.binary ?? packagedDaemon(state.remote)));
			state.verified = undefined;
			return [
				options.ssh ?? "ssh",
				...sshArguments(options),
				launchCommand(state.remote, file, options.loginShell === true),
			];
		},
		...(options.onLog === undefined ? {} : { onLog: options.onLog }),
	});
}

/**
 * A `Connection` to the target that does nothing until its first request. Each start detects the remote system (the
 * first time), verifies the daemon and deploys it if it is missing or changed, then starts it over `ssh`. A failure
 * (no network, an untrusted or changed host key) fails the requests waiting for that start with code `spawn_error`
 * and the `ssh` diagnostics as message; the next request tries again. `remote()` is the detected system, once known.
 */
export function sshConnection(options: SshConnectOptions): {
	connection: Connection;
	remote(): RemotePlatform | undefined;
} {
	const state: SshState = { remote: undefined, verified: undefined };
	return { connection: sshConnectionFor(options, state), remote: () => state.remote };
}

/**
 * Detect the remote system and deploy the daemon now, then return a `Connection` that starts it over `ssh`, like
 * `sshConnection`. Failures reject here: host keys must already be trusted (`scanHostKey`, `acceptHostKey`), otherwise
 * this rejects with `HostKeyUnknownError`.
 */
export async function connectSsh(
	options: SshConnectOptions,
): Promise<{ connection: Connection; remote: RemotePlatform }> {
	const remote = await detectPlatform(options);
	const verified = await deployDaemon(options, remote, options.binary ?? packagedDaemon(remote));
	for (const warning of remote.warnings) options.onLog?.(`${warning}\n`);
	return { connection: sshConnectionFor(options, { remote, verified }), remote };
}
