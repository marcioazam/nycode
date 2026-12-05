/**
 * The one owner of the hardening applied to every git subprocess nycode starts on its own.
 *
 * Untrusted repositories can configure `core.fsmonitor`, `core.hooksPath`, `diff.external`, or
 * `textconv` filters in `.git/config` and `.gitattributes`, and parent hooks can leak `GIT_DIR` or
 * `GIT_WORK_TREE` into child processes. Internal git queries use these helpers so repository config
 * cannot execute commands during passive inspection.
 */

// `git rev-parse --local-env-vars`: variables that select or reconfigure a repository. Inherited from the
// user's shell they would point Nycode's own git commands at another repository, index or config.
const REPO_LOCAL_GIT_ENV: ReadonlySet<string> = new Set([
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
]);

// Not repo-local per `git rev-parse --local-env-vars`, but each can run or redirect a program.
const EXTRA_GIT_ENV_VARS = ["GIT_EXEC_PATH", "GIT_EXTERNAL_DIFF", "GIT_PAGER"] as const;

// Read-only display commands also drop what could change their output or reach the network or a credential helper.
const READ_ONLY_STRIPPED_ENV_KEYS = [
	"GIT_DIFF_OPTS",
	"PAGER",
	"GIT_SSH",
	"GIT_SSH_COMMAND",
	"GIT_ASKPASS",
	"GIT_TEMPLATE_DIR",
] as const;

const PATCH_SUBCOMMANDS = new Set(["diff", "show", "log"]);
const PATCH_GUARD_ARGS = ["--no-ext-diff", "--no-textconv"] as const;

/**
 * `-c` options for git commands Nycode runs on its own (footer, /diff, worktrees, checkpoints, packages):
 * no embedded bare repositories, no repository hooks and no fsmonitor command, so opening a hostile
 * checkout never runs code it ships.
 */
export const SAFE_INTERNAL_GIT_CONFIG_ARGS: readonly string[] = [
	"-c",
	"safe.bareRepository=explicit",
	"-c",
	`core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
	"-c",
	"core.fsmonitor=false",
];

/**
 * Leading `git` flags for read-only display commands, placed after `SAFE_INTERNAL_GIT_CONFIG_ARGS`: no optional
 * index locks, no pager, no external diff driver, stable path quoting.
 */
export const SAFE_GIT_READONLY_FLAGS: readonly string[] = [
	"--no-optional-locks",
	"-c",
	"core.quotepath=off",
	"-c",
	"diff.relative=false",
	"-c",
	"diff.external=",
	"-c",
	"core.pager=cat",
];

/** Subcommand flags for `git diff` that block external diff drivers and textconv filters. */
export const SAFE_GIT_DIFF_ARGS: readonly string[] = [
	"--no-ext-diff",
	"--no-textconv",
	"--ita-visible-in-index",
	"--ignore-submodules=dirty",
];

/** Copy of `env` without repo-local `GIT_*` variables, including `GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>`. */
export function scrubRepoLocalGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const scrubbed: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(env)) {
		if (REPO_LOCAL_GIT_ENV.has(name) || name.startsWith("GIT_CONFIG_KEY_") || name.startsWith("GIT_CONFIG_VALUE_")) {
			continue;
		}
		scrubbed[name] = value;
	}
	return scrubbed;
}

/**
 * `env` for a git command that only reads: GIT_OPTIONAL_LOCKS=0 keeps `status` and `diff` from refreshing the index, so
 * they never take, or fail on, the `.git/index.lock` a concurrent commit or add holds. Never for a command that writes.
 */
export function readOnlyGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return { ...env, GIT_OPTIONAL_LOCKS: "0" };
}

/** Copy of `baseEnv` with repository-scoped and program-selecting `GIT_*` variables removed and prompts disabled. */
export function cleanGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...scrubRepoLocalGitEnv(baseEnv), GIT_TERMINAL_PROMPT: "0" };
	for (const key of EXTRA_GIT_ENV_VARS) {
		delete env[key];
	}
	return env;
}

/** `cleanGitEnv` for non-interactive, deterministic read-only commands: no index locks, no ssh or askpass hooks, C locale. */
export function safeGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env = readOnlyGitEnv(cleanGitEnv(baseEnv));
	for (const key of READ_ONLY_STRIPPED_ENV_KEYS) {
		delete env[key];
	}
	env.LC_ALL = "C";
	env.LANGUAGE = "";
	return env;
}

/**
 * Prepend `SAFE_INTERNAL_GIT_CONFIG_ARGS` before git global flags and add `--no-ext-diff --no-textconv`
 * immediately after `diff`/`show`/`log` subcommands.
 */
export function buildSafeGitArgs(args: readonly string[]): string[] {
	const result: string[] = [...SAFE_INTERNAL_GIT_CONFIG_ARGS];
	let subcommandInjected = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) continue; // a hole in a sparse array; never produced by the callers
		result.push(arg);
		if (subcommandInjected) continue;
		// Skip global options before the git subcommand (`-C <dir>`, `-c <k=v>`, `--git-dir <dir>`, `--work-tree <dir>`).
		if (arg === "-C" || arg === "-c" || arg === "--git-dir" || arg === "--work-tree" || arg === "--namespace") {
			const value = args[i + 1];
			if (value !== undefined) {
				result.push(value);
				i++;
			}
			continue;
		}
		if (arg.startsWith("-")) continue;
		subcommandInjected = true;
		if (PATCH_SUBCOMMANDS.has(arg)) {
			for (const guard of PATCH_GUARD_ARGS) {
				if (!args.includes(guard)) result.push(guard);
			}
		}
	}
	return result;
}
