import { encodedPowerShell } from "./remote-shell-quoting.ts";
import { HostKeyChangedError, HostKeyUnknownError, runSsh, type SshTarget } from "./ssh-command.ts";

/** A remote system the package ships a daemon for. */
export type RemotePlatform = {
	platform: "linux" | "android" | "darwin" | "windows";
	arch: "x64" | "arm64";
	/** The remote home directory, in the remote system's own spelling. */
	home: string;
	/** Windows: the shell `sshd` runs commands with (`DefaultShell`). */
	shell?: "cmd" | "powershell";
	/** Problems worth telling the owner about, such as Termux without `termux-exec`. */
	warnings: string[];
};

/** POSIX detection, run by the remote login shell; a Windows host answers through PowerShell instead. */
const POSIX_PROBE = `sh -c 'echo PI-ENV-PROBE; uname -s; uname -m; uname -o 2>/dev/null || echo -; printf "%s\\n" "$HOME" "\${TMPDIR:--}" "\${LD_PRELOAD:--}"'`;

const WINDOWS_PROBE = encodedPowerShell(
	"'PI-ENV-PROBE'; 'Windows'; [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString(); '-'; $HOME; '-'; '-'",
);

export function normalizeArch(machine: string): RemotePlatform["arch"] {
	const lower = machine.toLowerCase();
	if (lower === "x86_64" || lower === "amd64" || lower === "x64") return "x64";
	if (lower === "aarch64" || lower === "arm64") return "arm64";
	throw new Error(`Unsupported remote architecture: ${machine}`);
}

type Probe = { system: string; machine: string; os: string; home: string; tmpdir: string; preload: string };

function parseProbe(target: SshTarget, output: string): Probe {
	// Login shells may print a banner first.
	const lines = output.split(/\r?\n/);
	const start = lines.indexOf("PI-ENV-PROBE");
	if (start === -1) throw new Error(`Unexpected answer from ${target.host}: ${output.trim()}`);
	const [system = "", machine = "", os = "", home = "", tmpdir = "-", preload = "-"] = lines.slice(start + 1);
	return { system, machine, os, home, tmpdir, preload };
}

/** Termux works only with its own `TMPDIR` and with `termux-exec`, which makes `#!/usr/bin/env` shebangs work. */
function termuxWarnings(probe: Probe): string[] {
	const warnings: string[] = [];
	if (probe.tmpdir === "-") warnings.push("TMPDIR is not set; Termux's sshd normally sets it to $PREFIX/tmp.");
	if (!probe.preload.includes("termux-exec")) {
		warnings.push("termux-exec is not loaded (LD_PRELOAD); scripts with #!/usr/bin/env shebangs will fail.");
	}
	warnings.push("Android may suspend Termux; run termux-wake-lock on the device to keep the connection alive.");
	return warnings;
}

function hasControlCharacter(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/** Validate that a remote home directory is non-empty, has no control characters, and is absolute in remote syntax. */
export function validateRemoteHome(platform: RemotePlatform["platform"], home: string): string {
	if (home === "" || hasControlCharacter(home)) {
		throw new Error(`Invalid remote home directory for ${platform}: ${JSON.stringify(home)}`);
	}
	const isAbsolute =
		platform === "windows"
			? /^[A-Za-z]:[\\/]/.test(home) || /^\\\\[^\\/]+\\[^\\/]+/.test(home)
			: home.startsWith("/");
	if (!isAbsolute) {
		throw new Error(`Remote home directory for ${platform} must be an absolute path: ${JSON.stringify(home)}`);
	}
	return home;
}

/** Which system the target runs: `uname` through the login shell, or PowerShell on Windows. */
export async function detectPlatform(target: SshTarget): Promise<RemotePlatform> {
	let probe: Probe;
	try {
		probe = parseProbe(target, await runSsh(target, POSIX_PROBE));
	} catch (error) {
		// cmd.exe or PowerShell as the remote shell: no `sh`, or one that gets the probe's quotes wrong.
		if (error instanceof HostKeyUnknownError || error instanceof HostKeyChangedError) throw error;
		probe = parseProbe(target, await runSsh(target, WINDOWS_PROBE));
	}
	// Git Bash as Windows' default SSH shell: ask PowerShell for Windows' own architecture and home spelling.
	if (/^(MINGW|MSYS|CYGWIN)/.test(probe.system)) probe = parseProbe(target, await runSsh(target, WINDOWS_PROBE));
	const arch = normalizeArch(probe.machine);
	const { system, os, home } = probe;
	if (system === "Windows") {
		validateRemoteHome("windows", home);
		// cmd.exe expands %OS%; PowerShell prints it as is.
		const shell = (await runSsh(target, "echo %OS%")).includes("Windows_NT") ? "cmd" : "powershell";
		return { platform: "windows", arch, home, shell, warnings: [] };
	}
	if (system === "Darwin") {
		validateRemoteHome("darwin", home);
		return { platform: "darwin", arch, home, warnings: [] };
	}
	if (system === "Linux") {
		const platform = os === "Android" ? "android" : "linux";
		validateRemoteHome(platform, home);
		return { platform, arch, home, warnings: platform === "android" ? termuxWarnings(probe) : [] };
	}
	throw new Error(`Unsupported remote system: ${system}`);
}
