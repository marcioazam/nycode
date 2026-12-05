// Paths of PowerShell commands: the spellings Windows accepts for one location (drive-relative, extended-length, admin
// shares, WSL shares, trailing dots, alternate streams, wildcards) are reduced to what the secret and root rules test.
import { abspath, basename, expanduser, isabs, join, normpath, realpath } from "../py-path.ts";
import { readDenied, secretGlobComponent } from "../rules/read.ts";
import { stripQuotes, words } from "./syntax.ts";

const POSIX_SYSTEM_ROOTS = words("/home /usr /etc /bin /sbin /lib /lib64 /boot /var /opt /root /srv");
const HOME_VAR_TARGETS = words(
	// biome-ignore lint/suspicious/noTemplateCurlyInString: literal PowerShell variable expressions a command may contain
	"~ $home ${home} $env:home ${env:home} $env:userprofile ${env:userprofile} $env:homedrive ${env:homedrive} $env:systemroot ${env:systemroot} $env:windir ${env:windir} $env:systemdrive ${env:systemdrive}",
);

const WIN_DRIVE_ROOT_RE = /^[a-z]:$/i;
const WIN_SYSTEM_ROOT_RE = /^[a-z]:\/(windows|program files|program files \(x86\)|users)$/i;
const WIN_USER_PATH_RE = /^[a-z]:\/users\/[^/]+\/(.+)$/i;
const HOME_VAR_PREFIX_RE = /^(\$(?:home|env:home|env:userprofile)|\$\{(?:home|env:home|env:userprofile)\})(\/.*)?$/i;
const PROVIDER_PREFIX_RE = /^[a-z0-9_.\\]+::/i;
// `.env::$DATA`: the stream type must go before the provider prefix, or `.env::` reads as a provider.
const STREAM_TYPE_RE = /::\$[a-z_]+$/i;
const ENV_GLOB_RE = /^\.env[*?]/i;
const UNC_DEVICE_RE = /^\/\/[?.]\//;
const ADMIN_SHARE_RE = /^\/\/[^/]+\/([a-z])\$(\/.*)?$/i;
const WSL_SHARE_RE = /^\/\/wsl(?:\$|\.localhost)\/[^/]+(\/.*)?$/i;
const DRIVE_RELATIVE_RE = /^[a-z]:(?=[^/])/i;

/** `//?/C:/x`, `//host/c$/x`, `//wsl$/distro/x` and `C:x` (relative to the drive's directory) as the location they name. */
function windowsSpelling(path: string): string {
	const plain = path.replace(UNC_DEVICE_RE, "");
	const share = ADMIN_SHARE_RE.exec(plain);
	if (share !== null) return `${share[1] ?? ""}:${share[2] ?? "/"}`;
	const wsl = WSL_SHARE_RE.exec(plain);
	if (wsl !== null) return wsl[1] ?? "/";
	return plain.replace(DRIVE_RELATIVE_RE, "");
}

/** A path word with quotes, provider prefix and the Windows spellings removed, in forward slashes. */
function cleanPsPath(rawPath: string): string {
	return windowsSpelling(
		stripQuotes(rawPath).replace(STREAM_TYPE_RE, "").replace(PROVIDER_PREFIX_RE, "").replaceAll("\\", "/"),
	);
}

function stripTrailingSlashes(text: string): string {
	let end = text.length;
	for (;;) {
		if (end >= 1 && text[end - 1] === "/") end -= 1;
		else if (end >= 2 && text[end - 1] === "*" && text[end - 2] === "/") end -= 2;
		else break;
	}
	return text.slice(0, end);
}

/** A recursive delete of this path takes the filesystem root, a drive, the home directory or a system directory. */
export function catastrophicPsTarget(rawTarget: string): boolean {
	const cleaned = cleanPsPath(rawTarget);
	if (cleaned === "") return false;
	const collapsed = cleaned.startsWith("/") ? normpath(cleaned).replace(/^\/+/, "/") : cleaned.replace(/\/+/g, "/");
	const stripped = stripTrailingSlashes(collapsed);
	return (
		(stripped === "" && cleaned.startsWith("/")) ||
		POSIX_SYSTEM_ROOTS.has(stripped) ||
		HOME_VAR_TARGETS.has(stripped.toLowerCase()) ||
		stripped === expanduser("~") ||
		WIN_DRIVE_ROOT_RE.test(stripped) ||
		WIN_SYSTEM_ROOT_RE.test(stripped)
	);
}

/** The absolute path a word names from `cwd`, with `~` and the home variables expanded. */
export function resolvePsPath(rawPath: string, cwd: string): string {
	const cleaned = cleanPsPath(rawPath);
	const homeVar = HOME_VAR_PREFIX_RE.exec(cleaned);
	const expanded = homeVar
		? `${expanduser("~").replace(/\/+$/, "")}${homeVar[2] ?? ""}`
		: cleaned.startsWith("~")
			? expanduser(cleaned)
			: cleaned;
	return abspath(isabs(expanded) ? expanded : join(cwd || process.cwd(), expanded));
}

/** The directory `Set-Location <word>` moves to, or undefined when it cannot be known (`$dir`, `-`, `+`). */
export function directoryTarget(rawPath: string, cwd: string): string | undefined {
	const cleaned = cleanPsPath(rawPath);
	if (cleaned === "" || cleaned === "-" || cleaned === "+") return undefined;
	if (!HOME_VAR_PREFIX_RE.test(cleaned) && cleaned.includes("$")) return undefined;
	return resolvePsPath(rawPath, cwd);
}

/** Windows drops trailing dots and spaces from a name and ignores an alternate stream suffix: `.env.` and `.env::$DATA` are `.env`. */
function ntfsAlias(path: string): string {
	const slash = path.lastIndexOf("/");
	const name = path
		.slice(slash + 1)
		.replace(/:.*$/, "")
		.replace(/[. ]+$/, "");
	return `${path.slice(0, slash + 1)}${name}`;
}

/** Whether reading this path word reads a secret (a `.env` file, a credential, a key), by the path or by a wildcard that matches one. */
export function isPsSecretPath(rawPath: string, cwd: string): boolean {
	const cleaned = cleanPsPath(rawPath);
	if (cleaned === "") return false;
	const resolved = resolvePsPath(rawPath, cwd);
	for (const candidate of [resolved, ntfsAlias(resolved)]) {
		if (readDenied(candidate) || readDenied(realpath(candidate))) return true;
	}
	const base = basename(resolved);
	if (ENV_GLOB_RE.test(base)) return true;
	if (resolved.split("/").some(secretGlobComponent)) return true;
	if (base !== base.toLowerCase() && readDenied(join(cwd || process.cwd(), base.toLowerCase()))) return true;
	const winUserMatch = WIN_USER_PATH_RE.exec(cleaned);
	return winUserMatch !== null && readDenied(normpath(join(expanduser("~"), winUserMatch[1] ?? "")));
}
