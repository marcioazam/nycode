// Read, Grep and device rules of the guard: secrets are never read (cloud, git and npm credentials included, by the real
// path too), a Grep may not reach an area of secrets, and a write to /dev/* is denied outside a short list.
// Port of the rules of permissions/rules.py that do not depend on the Bash lexer.
import * as fs from "node:fs";
import { Minimatch } from "minimatch";
import type { Finding } from "../lex/tokens.ts";
import { abspath, basename, expanduser, isabs, join, nativeRealpath, normpath, realpath } from "../py-path.ts";

const GREP_LISTING_LIMIT = 20_000;
// gcloud keeps credentials.db and access_tokens.db in ~/.config/gcloud (older SDKs and some tools in ~/.gcloud).
const READ_DENY_DIR_NAMES = [".ssh", ".config/claude-secrets", ".gnupg", ".config/gcloud", ".gcloud"];
const DIR_LISTING_DENY_NAMES = [".ssh", ".gnupg", ".aws", ".kube", ".config/claude-secrets", ".nycode/agent"];
const AGENT_DIR_SECRET_FILES = ["auth.json", "mcp-auth.json", ".credentials.json", "local.env"];
const READ_DENY_FILE_NAMES = [
	...[".codex/auth.json", ".config/mcp/secrets.env", ".nycode/agent/auth.json", ".nycode/agent/mcp-auth.json"],
	...[".nycode/agent/.credentials.json", ".nycode/agent/local.env"],
	...[".aws/credentials", ".netrc", ".git-credentials", ".config/gh/hosts.yml", ".docker/config.json", ".kube/config"],
	...[".npmrc", ".pypirc"],
	// Credential stores of other agent CLIs.
	...[".local/share/opencode/auth.json", ".local/share/opencode/mcp-auth.json"],
	...[".config/github-copilot/apps.json"],
];
const READ_ENV_SAFE_SUFFIXES = [".example", ".sample", ".template", ".dist"];
const READ_DENY_ENV_RE = /^\.env(\.[^\n]+)?\n?$/i;
const PROC_ENVIRON_RE = /^\/proc\/[^/]+(\/task\/[^/]+)?\/environ\n?$/;
const DEV_SAFE_RE = /^\/dev\/(null|zero|full|stdout|stderr|stdin|tty|fd\/[^\n]+|pts\/[^\n]+|shm\/[^\n]+)\n?$/;
const CLAUDE_CREDS_SUFFIX = "/.credentials.json";

function isCaseInsensitivePlatform(platform: NodeJS.Platform): boolean {
	return platform === "darwin" || platform === "win32";
}

function normalizeCase(text: string, fold: boolean): string {
	return fold ? text.toLowerCase() : text;
}

/** Match `<home>/.claude(-<profile>)?/.credentials.json` (optional trailing newline) in linear time. */
function isClaudeCredentialsPath(path: string, home: string, fold: boolean): boolean {
	const candidate = normalizeCase(path.endsWith("\n") ? path.slice(0, -1) : path, fold);
	const prefix = `${normalizeCase(home, fold)}/.claude`;
	if (!candidate.startsWith(prefix) || !candidate.endsWith(CLAUDE_CREDS_SUFFIX)) return false;
	const middle = candidate.slice(prefix.length, candidate.length - CLAUDE_CREDS_SUFFIX.length);
	return middle === "" || (middle.startsWith("-") && !middle.includes("/"));
}

/** The home directory and its real path: the list of secrets holds for both. */
function homes(): string[] {
	const home = expanduser("~");
	return [...new Set([home, realpath(home), nativeRealpath(home)])];
}

/** The custom agent directory (`NYCODE_CODING_AGENT_DIR`) and its real path, when configured. */
function agentDirs(): string[] {
	const raw = process.env.NYCODE_CODING_AGENT_DIR?.trim();
	if (!raw) return [];
	const dir = abspath(expanduser(raw));
	return [...new Set([dir, realpath(dir), nativeRealpath(dir)])];
}

export function inside(path: string, root: string): boolean {
	if (root === "") return false;
	if (path === root) return true;
	let end = root.length;
	while (end > 0 && root.charCodeAt(end - 1) === 47) end--;
	return path.startsWith(`${root.slice(0, end)}/`);
}

/** Writing to /dev/* is denied outside null, zero, full, stdout, stderr, stdin, tty and fd, pts and shm entries. */
export function devBlocked(target: string, cwd = ""): boolean {
	// A relative target is judged where the command runs: `cd /dev && dd of=sda` writes /dev/sda.
	const absolute = target.startsWith("/") ? target : cwd.startsWith("/") ? join(cwd, target) : "";
	if (absolute === "") return false;
	const p = normpath(absolute).replace(/^\/+/, "/");
	return p.startsWith("/dev/") && !DEV_SAFE_RE.test(p);
}

const envDenied = (base: string): boolean => {
	const lower = base.toLowerCase();
	return READ_DENY_ENV_RE.test(lower) && !READ_ENV_SAFE_SUFFIXES.some((s) => lower.endsWith(s));
};

const SECRET_NAMES = new Set([
	...[".netrc", ".git-credentials", ".npmrc", ".pypirc", "credentials", "credentials.json", ".credentials.json"],
	...["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "auth.json", "mcp-auth.json", "local.env", "secrets.env"],
	...[".ssh", ".gnupg", ".aws", ".kube", ".gcloud", "claude-secrets"],
]);

/** Whether one path component is a secret by name alone (`id_rsa`, `.env.local`, `.ssh`): for a cwd the guard lost. */
export function secretPathName(name: string): boolean {
	return SECRET_NAMES.has(name.toLowerCase()) || envDenied(name);
}

const SECRET_GLOB_CANDIDATES = [...SECRET_NAMES, ".env", ".env.local", ".env.production", ".env.development"];

/** A glob component (`id_*`) with a 2+ char literal prefix that really matches a secret name (`id*.ts` does not). */
export function secretGlobComponent(name: string): boolean {
	if (name.search(/[*?[]/) < 2) return false;
	const glob = new Minimatch(name, { dot: true, nocase: true });
	return SECRET_GLOB_CANDIDATES.some((n) => glob.match(n));
}

/**
 * Canonicalize a path for guard secret checks: resolves existing prefixes via `fs.realpathSync.native`
 * (with ancestor fallback for non-existent leaves) and folds case on case-insensitive platforms (`darwin`/`win32`).
 */
export function canonicalizePathForGuard(targetPath: string, platform: NodeJS.Platform = process.platform): string {
	const resolved = nativeRealpath(abspath(expanduser(targetPath)));
	return normalizeCase(resolved, isCaseInsensitivePlatform(platform));
}

/** `p` is absolute and normalized (the caller tests the real path too). */
export function readDenied(p: string, platform: NodeJS.Platform = process.platform): boolean {
	const fold = isCaseInsensitivePlatform(platform);
	const cmp = normalizeCase(p, fold);
	const hs = homes();
	const ads = agentDirs();
	return (
		hs.some((h) => READ_DENY_FILE_NAMES.some((f) => normalizeCase(join(h, f), fold) === cmp)) ||
		ads.some((d) => AGENT_DIR_SECRET_FILES.some((f) => normalizeCase(join(d, f), fold) === cmp)) ||
		hs.some((h) => READ_DENY_DIR_NAMES.some((d) => inside(cmp, normalizeCase(join(h, d), fold)))) ||
		hs.some((h) => isClaudeCredentialsPath(p, h, fold)) ||
		envDenied(basename(p)) ||
		PROC_ENVIRON_RE.test(p)
	);
}

/** Mandatory ripgrep exclude globs for filenames denied everywhere (safe .env.* suffixes stay searchable). */
export const GREP_DENY_GLOBS: readonly string[] = ["!.env", "!**/.env"];

/** Whether an absolute path (or its realpath target) is a denied secret for Read/Grep. */
export function isReadDenied(path: string, platform: NodeJS.Platform = process.platform): boolean {
	const p = abspath(path);
	return readDenied(p, platform) || readDenied(realpath(p), platform) || readDenied(nativeRealpath(p), platform);
}

function absolute(path: string, cwd: string): string {
	return abspath(expanduser(isabs(path) || path.startsWith("~") ? path : join(cwd || process.cwd(), path)));
}

/** The Read tool: a secret, or a link to one, is denied. */
export function checkRead(path: string, cwd: string, platform: NodeJS.Platform = process.platform): Finding[] {
	if (path === "") return [];
	const p = absolute(path, cwd);
	if (isReadDenied(p, platform)) return [["deny", `leitura de segredo bloqueada: ${p}`, "secret.read"]];
	return [];
}

/** A path that holds a secret deeper down, or anything under /proc; empty when it covers none. */
function coversSecret(p: string): string {
	if (p === "/proc" || p.startsWith("/proc/")) return "/proc";
	const root = p.replace(/\/+$/, "") || "/";
	const prefix = `${root}/`;
	const secrets = new Set<string>();
	for (const h of homes()) for (const n of [...READ_DENY_FILE_NAMES, ...READ_DENY_DIR_NAMES]) secrets.add(join(h, n));
	for (const d of agentDirs()) for (const f of AGENT_DIR_SECRET_FILES) secrets.add(join(d, f));
	for (const secret of [...secrets].sort()) {
		if (secret !== root && secret.startsWith(prefix)) return secret;
	}
	return "";
}

function isDirectory(p: string): boolean {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
}

/** Why a Grep path (already absolute) is denied; empty when it is free. */
function grepDenied(p: string): string {
	if (readDenied(p)) return "segredo";
	if (homes().includes(p) || p === "/") return "diretório amplo (home ou raiz)";
	const covered = coversSecret(p);
	if (covered) return `ancestral de ${covered}`;
	if (!isDirectory(p)) return "";
	try {
		const dir = fs.opendirSync(p);
		try {
			for (let k = 0, e = dir.readSync(); e !== null; k++, e = dir.readSync()) {
				if (k >= GREP_LISTING_LIMIT) return "diretório grande demais para conferir";
				const full = join(p, e.name);
				if (
					readDenied(full) ||
					(e.isSymbolicLink() && (readDenied(realpath(full)) || readDenied(nativeRealpath(full))))
				)
					return `guarda ${e.name}`;
			}
		} finally {
			dir.closeSync();
		}
	} catch {
		return "";
	}
	return "";
}

/** The Grep tool (no path means the cwd): the Read denial, for a file, a tree or a directory. */
export function checkGrep(path: string | undefined, cwd: string): Finding[] {
	const p = path ? absolute(path, cwd) : abspath(cwd);
	for (const cand of new Set([p, realpath(p), nativeRealpath(p)])) {
		const why = grepDenied(cand);
		if (why) return [["deny", `Grep em área de segredos bloqueado (${why}): ${p}`]];
	}
	return [];
}

function dirListingDenied(cand: string): boolean {
	if (readDenied(cand)) return true;
	if (cand === "/proc" || cand.startsWith("/proc/")) return true;
	return homes().some((h) => DIR_LISTING_DENY_NAMES.some((d) => inside(cand, join(h, d))));
}

/** Static path prefix before the first glob metacharacter, when `pattern` carries a root (`~/` or `/`). */
function patternPathPrefix(pattern: string): string | undefined {
	if (!(pattern.startsWith("~/") || pattern.startsWith("/"))) return undefined;
	const cut = pattern.search(/[*?[]/);
	const prefix = (cut < 0 ? pattern : pattern.slice(0, cut)).replace(/\/+$/, "");
	return prefix || undefined;
}

/**
 * Directory-listing guard for `Find`/`Glob` and `LS`.
 * Denies secret areas (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.config/claude-secrets`,
 * `~/.nycode/agent`, `/proc`, and any `readDenied` path) without blocking ordinary workspace
 * listings in repositories that contain a root `.env` file.
 */
export function checkDirListing(path: string | undefined, cwd: string, label: string, pattern?: string): Finding[] {
	const targets: string[] = [path ? absolute(path, cwd) : abspath(cwd)];
	const fromPattern = pattern ? patternPathPrefix(pattern) : undefined;
	if (fromPattern) targets.push(absolute(fromPattern, cwd));
	for (const p of targets) {
		for (const cand of new Set([p, realpath(p), nativeRealpath(p)])) {
			if (dirListingDenied(cand)) return [["deny", `${label} em área de segredos bloqueado: ${p}`]];
		}
	}
	return [];
}

/**
 * Why running a command over every file under `path` could reach a secret (the root is a secret, is inside a
 * secret area, or holds one: home, `/`, an ancestor of `~/.ssh`, a directory with a `.env*`); empty when it is free.
 */
export function searchRootSecretArea(path: string | undefined, cwd: string): string {
	const p = path ? absolute(path, cwd) : abspath(cwd);
	for (const cand of new Set([p, realpath(p), nativeRealpath(p)])) {
		if (dirListingDenied(cand)) return "segredo";
		const why = grepDenied(cand);
		if (why) return why;
	}
	return "";
}
