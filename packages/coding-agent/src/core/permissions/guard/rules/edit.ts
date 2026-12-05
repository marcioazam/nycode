// The Edit, Write and MultiEdit rules: hard-denied credentials/agent-control files,
// protected shell/build config files, and working-directory write boundaries.

import { getAgentDir } from "../../../../config.ts";
import {
	managedMcpPath,
	managedSettingsDropInDir,
	managedSettingsFile,
} from "../../../../extensions/_shared/settings/managed-settings.ts";
import { matchesPathRules } from "../../rules/path-rules.ts";
import type { Finding } from "../lex/tokens.ts";
import { abspath, basename, expanduser, isabs, join, realpath, tempDir } from "../py-path.ts";
import { inside } from "./read.ts";

export interface FileCheckOptions {
	bypass?: boolean;
	additionalDirectories?: string[];
	blockWritesOutsideWorkingDirectories?: boolean;
	workingDirectoriesExclude?: string[];
	/** An isolated subagent's worktree root: any write whose path or real path leaves it is denied (also under bypass). */
	isolatedWorktreeRoot?: string;
}

const ENV_SAFE_SUFFIXES = [".example", ".sample", ".template", ".dist"];

const AGENT_DENY_FILES = ["auth.json", "mcp-auth.json", ".credentials.json", "local.env", "settings.json"];

const HARD_DENY_DIR_NAMES = [".ssh", ".gnupg", ".aws", ".config/claude-secrets", ".kube"];

const HARD_DENY_HOME_FILES = [
	".local/bin/nycode",
	".docker/config.json",
	".config/gh/hosts.yml",
	".netrc",
	".git-credentials",
	".pypirc",
	".codex/auth.json",
];

const KEY_FILE_SUFFIXES = [".pem", ".key", ".p12", ".pfx"];
const KEY_NAME_RE = /^id_(rsa|ed25519|ecdsa|dsa)/;
const CLAUDE_CREDS_SEGMENT_RE = /^\.claude(-[^/]+)?$/;

const ASK_PROTECTED_FILES = new Set([
	".zshrc",
	".zshenv",
	".zprofile",
	".zlogin",
	".zlogout",
	".bashrc",
	".bash_profile",
	".bash_login",
	".bash_aliases",
	".bash_logout",
	".profile",
	".envrc",
	".npmrc",
	".yarnrc",
	".yarnrc.yml",
	".yarnrc.yaml",
	"bunfig.toml",
	".bunfig.toml",
	".bazelrc",
	".bazelversion",
	".bazeliskrc",
	".pre-commit-config.yaml",
	"lefthook.yml",
	"lefthook.yaml",
	".lefthook.yml",
	".lefthook.yaml",
	".devcontainer.json",
	".mcp.json",
	".claude.json",
]);

const ASK_HOME_DIRS = [".config/git", ".config/gh", ".docker"];
const ASK_PATH_DIR_SEGMENTS = new Set([".devcontainer", ".husky", ".git"]);

function homes(): string[] {
	const home = expanduser("~");
	return [...new Set([home, realpath(home)])];
}

function agentDirs(): string[] {
	const agent = getAgentDir();
	const dirs = new Set<string>([abspath(agent), realpath(agent)]);
	for (const h of homes()) {
		const fallback = join(h, ".nycode/agent");
		dirs.add(fallback);
		dirs.add(realpath(fallback));
	}
	return [...dirs];
}

function isManagedControlPath(p: string): boolean {
	const managed = abspath(managedSettingsFile());
	const mcp = abspath(managedMcpPath(managed));
	const dropIn = abspath(managedSettingsDropInDir(managed));
	const exacts = [managed, realpath(managed), mcp, realpath(mcp)];
	if (exacts.includes(p)) return true;
	return inside(p, dropIn) || inside(p, realpath(dropIn));
}

function isClaudeCredentialsFile(p: string, hs: string[]): boolean {
	if (basename(p) !== ".credentials.json") return false;
	for (const h of hs) {
		const prefix = `${h.replace(/\/+$/, "")}/`;
		if (!p.startsWith(prefix)) continue;
		const rest = p.slice(prefix.length).split("/");
		if (rest.length === 2 && CLAUDE_CREDS_SEGMENT_RE.test(rest[0])) return true;
	}
	return false;
}

/** Hard deny: the managed policy files and the agent's own control and auth files. */
function controlFileFinding(path: string): Finding | undefined {
	if (isManagedControlPath(path)) return ["deny", `arquivo de política administrada protegido: ${path}`];
	if (agentDirs().some((dir) => AGENT_DENY_FILES.some((f) => join(dir, f) === path))) {
		return ["deny", `arquivo crítico do agente protegido: ${path}`];
	}
	return undefined;
}

/** Hard deny: credential files and folders at fixed places (the home's `.ssh`, `.aws`, ...). */
function credentialPlaceFinding(path: string): Finding | undefined {
	const hs = homes();
	if (
		isClaudeCredentialsFile(path, hs) ||
		hs.some((h) => HARD_DENY_HOME_FILES.some((n) => join(h, n) === path)) ||
		hs.some((h) => HARD_DENY_DIR_NAMES.some((d) => inside(path, join(h, d))))
	) {
		return ["deny", `arquivo de credenciais/segredos protegido: ${path}`];
	}
	return undefined;
}

/**
 * The hard denies that name a fixed place (managed policy, agent control files, credential folders). A Bash command
 * that writes there is denied as the Edit tool is; the by-name rules (`*.key`, `.env`) are left out because they
 * would catch ordinary project files written by a shell redirect.
 */
export function protectedPlaceFinding(path: string): Finding | undefined {
	return controlFileFinding(path) ?? credentialPlaceFinding(path);
}

function sensitiveFile(path: string, bypass: boolean): Finding | undefined {
	const hs = homes();
	const base = basename(path);

	// 1. Hard deny (immune to bypass): agent control/auth files, managed policy, secrets, private keys.
	const control = controlFileFinding(path);
	if (control) return control;
	if (base === "auth.json" || base === ".credentials.json") {
		return ["deny", `arquivo de credenciais protegido: ${path}`];
	}
	if (KEY_FILE_SUFFIXES.some((s) => base.endsWith(s)) || KEY_NAME_RE.test(base)) {
		return ["deny", `chave/certificado protegido: ${base}`];
	}
	const credential = credentialPlaceFinding(path);
	if (credential) return credential;

	// 2. Project `.env` / `.env.*` (non-example): denied under bypass, interactive ask otherwise.
	if ((base === ".env" || base.startsWith(".env.")) && !ENV_SAFE_SUFFIXES.some((s) => base.endsWith(s))) {
		return [bypass ? "deny" : "ask", `arquivo de segredos ${base}`];
	}

	// 3. Protected shell/toolchain/git configuration files: ask interactively.
	if (ASK_PROTECTED_FILES.has(base)) {
		return ["ask", `arquivo sensível ${path}`];
	}
	const parts = path.split("/").filter(Boolean);
	if (
		parts.slice(0, -1).some((seg) => ASK_PATH_DIR_SEGMENTS.has(seg)) ||
		hs.some((h) => ASK_HOME_DIRS.some((d) => inside(path, join(h, d))))
	) {
		return ["ask", `diretório sensível ${path}`];
	}
	return undefined;
}

/**
 * Writing git's own metadata: hooks and config run code or redirect the repository on the next git command, so they
 * are denied; any other path under `.git/` (refs, HEAD, index, a stale lock) asks.
 */
export function gitMetadataFinding(path: string): Finding | undefined {
	const at = path.lastIndexOf("/.git/");
	const inGit = at >= 0 ? path.slice(at + "/.git/".length) : path.endsWith("/.git") ? "" : undefined;
	if (inGit === undefined) return undefined;
	if (inGit === "config" || inGit === "hooks" || inGit.startsWith("hooks/"))
		return ["deny", `escrita em .git/${inGit} (hooks/config executam código no próximo git)`, "fs.git-hooks"];
	return ["ask", `escrita direta em metadados do git: ${path}`, "fs.git-metadata"];
}

/**
 * The memory store's STANDING.md holds directives only the user writes (/memory pin, or the user's own editor):
 * the agent never edits it. Matched as a STANDING.md under a `memory` directory, so a project file of that name is free.
 */
export function standingFinding(path: string): Finding | undefined {
	if (basename(path) !== "STANDING.md" || !/\/memory(?:\/|$)/.test(path.slice(0, -"/STANDING.md".length)))
		return undefined;
	return ["deny", `STANDING.md da memória só o usuário altera (/memory pin): ${path}`, "fs.memory-standing"];
}

function allowedWriteRoots(cwd: string, project: string, additionalDirectories: readonly string[]): string[] {
	const roots = new Set<string>();
	for (const raw of [cwd, project, ...additionalDirectories]) {
		if (!raw) continue;
		const abs = abspath(raw);
		if (abs !== "/") roots.add(abs);
		const real = realpath(abs);
		if (real !== "/") roots.add(real);
	}
	return [...roots];
}

/** The absolute path and, when different, its real path: the forms the guard checks. */
function pathForms(path: string, cwd: string): { p: string; real: string; candidates: string[] } {
	const raw = isabs(path) || path.startsWith("~") ? path : join(cwd, path);
	const p = abspath(expanduser(raw));
	const real = realpath(p);
	return { p, real, candidates: real === p ? [p] : [p, real] };
}

/** Whether the guard treats `path` as sensitive (secrets, control files, protected configs), by its own predicate. */
export function isSensitivePath(path: string, cwd: string): boolean {
	return pathForms(path, cwd).candidates.some((c) => sensitiveFile(c, false) !== undefined);
}

/** Findings for writing `path`: hard-denied secrets/control files, protected configs, and working-directory boundaries. */
export function checkFile(path: string, cwd: string, project: string, options: FileCheckOptions = {}): Finding[] {
	if (path === "") return [];
	const baseCwd = cwd || process.cwd();
	const { p, real, candidates } = pathForms(path, baseCwd);
	const bypass = options.bypass === true;

	const hits = candidates
		.flatMap((c) => [gitMetadataFinding(c), standingFinding(c), sensitiveFile(c, bypass)])
		.filter((hit): hit is Finding => hit !== undefined);
	if (hits.length > 0) return [hits.find(([level]) => level === "deny") ?? hits[0]];

	// Only edit/write tools are bounded: a bash command that writes elsewhere cannot be proven, so it is out of scope here.
	const worktreeRoot = options.isolatedWorktreeRoot;
	if (worktreeRoot) {
		const roots = [...new Set([abspath(worktreeRoot), realpath(worktreeRoot)])];
		if (!candidates.every((c) => roots.some((r) => inside(c, r)))) {
			return [["deny", `subagente isolado só escreve dentro da worktree (${worktreeRoot}): ${p}`]];
		}
	}

	const excludes = options.workingDirectoriesExclude ?? [];
	const blockOutside = options.blockWritesOutsideWorkingDirectories === true;
	if (excludes.length > 0) {
		const anchors = { cwd: abspath(baseCwd), projectRoot: abspath(project || baseCwd), home: expanduser("~") };
		if (candidates.some((c) => matchesPathRules(c, excludes, anchors))) {
			return blockOutside
				? [["deny", `escrita fora dos diretórios de trabalho bloqueada (excluído): ${p}`]]
				: [["ask", `fora do projeto (excluído): ${p}`]];
		}
	}

	const roots = allowedWriteRoots(cwd, project, options.additionalDirectories ?? []);
	if (candidates.every((c) => roots.some((r) => inside(c, r)))) return [];

	if (blockOutside) {
		return [["deny", `escrita fora dos diretórios de trabalho bloqueada: ${p}`]];
	}
	const tmpRoots = [...new Set(["/tmp", tempDir(), "/var/tmp"].flatMap((r) => [r, realpath(r)]))];
	if (candidates.every((c) => tmpRoots.some((r) => inside(c, r)))) return [];
	return [["ask", `fora do projeto: ${real === p ? p : `${p} -> ${real}`}`]];
}
