import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeArch, type RemotePlatform, validateRemoteHome } from "./remote-platform.ts";
import { encodedPowerShell, quotePosix, quotePowerShell } from "./remote-shell-quoting.ts";
import { runSsh, type SshTarget } from "./ssh-command.ts";

/** The package directory, which holds `bin/`: two levels above this file in `src/ssh/` and in `dist/ssh/`. */
const packageRoot = fileURLToPath(new URL("../..", import.meta.url));

/** How long uploading the daemon over `ssh` may take before it is abandoned. */
const UPLOAD_TIMEOUT_MS = 300_000;

/** The daemon binary this package ships for a remote system. */
export function packagedDaemon(remote: Pick<RemotePlatform, "platform" | "arch">): string {
	const name = `nycode-env-${remote.platform}-${remote.arch}`;
	return join(packageRoot, "bin", name, remote.platform === "windows" ? "nycode-env.exe" : "nycode-env");
}

/** The daemon this package ships for the machine it runs on, e.g. for terminals of local sessions. */
export function localDaemon(): string {
	const platform = process.platform === "win32" ? "windows" : process.platform;
	if (platform !== "linux" && platform !== "android" && platform !== "darwin" && platform !== "windows") {
		throw new Error(`No nycode-env daemon for ${process.platform}`);
	}
	return packagedDaemon({ platform, arch: normalizeArch(process.arch) });
}

/** Where a daemon with this content lives on the remote machine: named by its SHA-256, so versions never collide. */
function daemonPath(remote: RemotePlatform, sha256: string): string {
	const home = validateRemoteHome(remote.platform, remote.home);
	const name = `nycode-env-${sha256.slice(0, 32)}`;
	return remote.platform === "windows"
		? `${home}\\.nycode\\mobile\\tools\\${name}.exe`
		: `${home}/.nycode/mobile/tools/${name}`;
}

const POSIX_HASH = `hash() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 "$1" | sed 's/.*= //'; else echo none; fi; }`;

/** Whether the remote file has this content: `present`, `missing`, or (POSIX without a hash tool) `nohash`. */
async function checkDaemon(
	target: SshTarget,
	remote: RemotePlatform,
	file: string,
	sha256: string,
): Promise<"present" | "missing" | "nohash"> {
	if (remote.platform === "windows") {
		const check = encodedPowerShell(
			`$f = ${quotePowerShell(file)}; if ((Test-Path -LiteralPath $f) -and ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLower() -eq '${sha256}')) { 'present' } else { 'missing' }`,
		);
		return (await runSsh(target, check)).trim().endsWith("present") ? "present" : "missing";
	}
	const check = `${POSIX_HASH}; f=${quotePosix(file)}; if [ -f "$f" ] && [ "$(hash "$f")" = ${sha256} ]; then echo present; elif [ "$(hash /dev/null)" = none ]; then echo nohash; else echo missing; fi`;
	const state = (await runSsh(target, `sh -c ${quotePosix(check)}`)).trim().split("\n").at(-1);
	return state === "present" || state === "nohash" ? state : "missing";
}

/**
 * Make sure the daemon is on the remote machine, verified by its SHA-256 before it ever runs.
 * The upload goes to a new temporary file and is renamed into place only once its hash matches.
 * Other hash-named daemons are left untouched so concurrent clients or restarts cannot lose a verified binary.
 * Returns the remote path of the binary.
 */
export async function deployDaemon(
	target: SshTarget,
	remote: RemotePlatform,
	binary = packagedDaemon(remote),
): Promise<string> {
	validateRemoteHome(remote.platform, remote.home);
	if (!existsSync(binary)) throw new Error(`No nycode-env daemon for ${remote.platform}-${remote.arch} at ${binary}`);
	const bytes = await readFile(binary);
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const file = daemonPath(remote, sha256);
	const state = await checkDaemon(target, remote, file, sha256);
	if (state === "present") return file;
	if (state === "nohash") throw new Error(`${target.host} has no sha256sum, shasum or openssl to verify nycode-env`);
	if (remote.platform === "windows") {
		const upload = encodedPowerShell(
			[
				"$ErrorActionPreference = 'Stop'",
				`$f = ${quotePowerShell(file)}`,
				"$d = Split-Path -Parent $f",
				"New-Item -ItemType Directory -Force -Path $d | Out-Null",
				"$t = Join-Path $d ('.nycode-env-' + [guid]::NewGuid().ToString() + '.tmp')",
				// PowerShell reads redirected stdin itself, as text lines for `$input`, so the binary comes as base64 lines
				// up to an end marker: Windows' sshd may never pass on the end of stdin.
				"$text = New-Object System.Text.StringBuilder",
				"foreach ($line in $input) { if ($line -eq 'PI-ENV-END') { break }; [void]$text.Append($line) }",
				"$bytes = [Convert]::FromBase64String($text.ToString())",
				"$out = [IO.File]::Open($t, 'CreateNew', 'Write', 'None'); $out.Write($bytes, 0, $bytes.Length); $out.Close()",
				`if ((Get-FileHash -Algorithm SHA256 -LiteralPath $t).Hash.ToLower() -ne '${sha256}') { Remove-Item -LiteralPath $t; throw 'nycode-env upload is corrupt' }`,
				// A running daemon or a virus scanner can hold the old file for a moment.
				"for ($i = 0; ; $i++) { try { Move-Item -Force -LiteralPath $t -Destination $f; break } catch { if ($i -ge 20) { throw }; Start-Sleep -Milliseconds 250 } }",
				"'deployed'",
			].join("; "),
		);
		const lines = bytes.toString("base64").replace(/.{1,76}/g, "$&\n");
		await runSsh(target, upload, { stdin: Buffer.from(`${lines}PI-ENV-END\n`), timeoutMs: UPLOAD_TIMEOUT_MS });
		return file;
	}
	const upload = [
		"set -e",
		POSIX_HASH,
		`f=${quotePosix(file)}`,
		'd=$(dirname "$f")',
		'mkdir -p "$d"',
		'chmod 700 "$d"',
		't=$(mktemp "$d/.nycode-env.XXXXXX")',
		'cat > "$t"',
		`if [ "$(hash "$t")" != ${sha256} ]; then rm -f "$t"; echo "nycode-env upload is corrupt" >&2; exit 1; fi`,
		'chmod 700 "$t"',
		'mv -f "$t" "$f"',
		"echo deployed",
	].join("\n");
	await runSsh(target, `sh -c ${quotePosix(upload)}`, { stdin: bytes, timeoutMs: UPLOAD_TIMEOUT_MS });
	return file;
}
