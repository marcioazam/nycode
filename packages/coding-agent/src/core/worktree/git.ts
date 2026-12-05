// Hardened git calls for worktree management: no inherited repository selectors, hooks, fsmonitor or prompts, a
// timeout on every call, and repo-local filter drivers neutralized where files are written or compared.

import { buildSafeGitArgs, cleanGitEnv, readOnlyGitEnv } from "../../git/hardened-git.ts";
import { execCommand } from "../exec/exec.ts";

/** Environment variables that redirect git to another repository, index or config. */
export const GIT_SELECTOR_ENV_KEYS = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_CEILING_DIRECTORIES",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_GRAFT_FILE",
	"GIT_REPLACE_REF_BASE",
	"GIT_ATTR_SOURCE",
] as const;

const GIT_TIMEOUT_MS = 30_000;
const SAFE_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

/** A copy of `env` without git repository selectors, with prompts and lazy fetches off. */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const out: NodeJS.ProcessEnv = { ...env };
	for (const key of Object.keys(out)) {
		if ((GIT_SELECTOR_ENV_KEYS as readonly string[]).includes(key) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) {
			delete out[key];
		}
	}
	out.GIT_TERMINAL_PROMPT = "0";
	out.GIT_NO_LAZY_FETCH = "1";
	return out;
}

export interface GitOptions {
	/** Extra `-c key=value` pairs, such as {@link localFilterOverrides}. */
	extraConfig?: string[];
	maxBuffer?: number;
	/** Return truncated output instead of failing when it exceeds `maxBuffer`. */
	allowTruncated?: boolean;
	/** The command only reads (status): it must not take `.git/index.lock` (GIT_OPTIONAL_LOCKS=0). */
	readOnly?: boolean;
	/** Extra variables set after the selector env is stripped (e.g. `GIT_INDEX_FILE` for one call). */
	env?: Record<string, string>;
}

/** Run one hardened git command; throws on a nonzero exit or a timeout. */
export async function runGit(
	cwd: string,
	args: string[],
	options: GitOptions = {},
): Promise<{ stdout: string; truncated: boolean }> {
	const result = await execCommand(
		"git",
		buildSafeGitArgs([...SAFE_CONFIG, ...(options.extraConfig ?? []), ...args]),
		cwd,
		{
			env: {
				...(options.readOnly ? readOnlyGitEnv(gitEnv(cleanGitEnv())) : gitEnv(cleanGitEnv())),
				...options.env,
			},
			timeout: GIT_TIMEOUT_MS,
			maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
		},
	);
	if (result.truncated && options.allowTruncated) return { stdout: result.stdout, truncated: true };
	if (result.code !== 0 || result.killed) {
		const detail = result.stderr.trim() || (result.killed ? "timed out" : `exit ${result.code}`);
		throw new Error(`git ${args[0] ?? ""} failed: ${detail}`);
	}
	return { stdout: result.stdout, truncated: false };
}

/** {@link runGit} with trimmed stdout. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
	return (await runGit(cwd, args)).stdout.trim();
}

/**
 * `-c` overrides that blank every filter driver defined in the repository's own config (includes too), so a tampered
 * `.git/config` runs nothing during checkout, status or removal. Drivers from global or system config (git-lfs) stay.
 */
export async function localFilterOverrides(repoCwd: string): Promise<string[]> {
	let listing = "";
	try {
		// --includes: with --local git skips include.path files by default, and drivers defined there would still run.
		listing = await git(
			repoCwd,
			"config",
			"--local",
			"--includes",
			"--null",
			"--name-only",
			"--get-regexp",
			"^filter\\.",
		);
	} catch {
		// No local filter entries (git exits 1): nothing to neutralize.
		return [];
	}
	const names = new Set<string>();
	for (const key of listing.split("\0")) {
		const m = /^filter\.(.+)\.(clean|smudge|process|required)$/i.exec(key.trim());
		if (m?.[1]) names.add(m[1]);
	}
	const out: string[] = [];
	for (const name of names) {
		out.push("-c", `filter.${name}.clean=`, "-c", `filter.${name}.smudge=`);
		out.push("-c", `filter.${name}.process=`, "-c", `filter.${name}.required=false`);
	}
	return out;
}
