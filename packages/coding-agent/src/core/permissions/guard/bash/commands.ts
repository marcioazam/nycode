// What a single command is allowed to do: the static table of the guard (rm, dd, mkfs, chmod, kill, git, docker...).
// Port of the body of `check_segment` of the former Python guard, without the indirections (those live in rules.ts).

import * as os from "node:os";
import { type Finding, longOpt, shortFlags } from "../lex/tokens.ts";
import { SHELLS } from "../lex/wrappers.ts";
import { globPaths } from "../modes/glob.ts";
import { abspath, basename, expanduser, isabs, join, normpath } from "../py-path.ts";
import { checkGit } from "../rules/git.ts";
import { devBlocked, isReadDenied } from "../rules/read.ts";
import { fullMatchPattern, matchesSelf, selfKillMessage } from "./self-kill.ts";

const POWER_CMDS = new Set(["shutdown", "reboot", "poweroff", "halt"]);
const SYSTEMCTL_POWER = new Set(["poweroff", "reboot", "halt", "kexec"]);
const SFDISK_READ_FLAGS = new Set([
	"-l",
	"--list",
	"-s",
	"--show-size",
	"-d",
	"--dump",
	"-J",
	"--json",
	"-F",
	"--list-free",
	"-V",
	"--verify",
	"-h",
	"--help",
]);
const CATASTROPHIC_ROOTS = new Set([
	"",
	"/home",
	"/Users",
	"/usr",
	"/etc",
	"/bin",
	"/sbin",
	"/lib",
	"/lib64",
	"/boot",
	"/var",
	"/opt",
	"/root",
	"/srv",
]);
// biome-ignore lint/suspicious/noTemplateCurlyInString: the literal text a shell command may contain
const HOME_BRACE = "${HOME}";
const HOME_VAR_MOD_RE = /^\$\{HOME[:%+?=#/-][^}]*\}(?=\/|$)/;
const hasAny = (flags: Set<string>, ...names: string[]): boolean => names.some((n) => flags.has(n));

/** Python `os.path.normpath` for an absolute path with the leading `//` collapsed; other paths stay. */
export function normPath(p: string): string {
	return p.startsWith("/") ? normpath(p).replace(/^\/+/, "/") : p;
}

/** Values of -t and --target-directory (cp, mv). */
export function targetDirs(args: string[]): string[] {
	const out: string[] = [];
	for (const [i, a] of args.entries()) {
		if (a.startsWith("--target-directory=")) out.push(a.slice(a.indexOf("=") + 1));
		else if ((a === "-t" || a === "--target-directory") && i + 1 < args.length) out.push(args[i + 1]);
	}
	return out;
}

/** The path with its trailing run of `/` and `/*` removed (the regex `(/\*?)+$` without its quadratic cost). */
function stripTrailingSlashes(t: string): string {
	let end = t.length;
	for (;;) {
		if (end >= 1 && t[end - 1] === "/") end -= 1;
		else if (end >= 2 && t[end - 1] === "*" && t[end - 2] === "/") end -= 2;
		else break;
	}
	return t.slice(0, end);
}

function normalizeAbsolute(path: string): string {
	return stripTrailingSlashes(normPath(path));
}

function joinAnchor(base: string, rest: string): string {
	return base.replace(/\/+$/, "") + rest || "/";
}

function isSameOrAncestor(candidate: string, target: string): boolean {
	return candidate === "" || candidate === target || target.startsWith(`${candidate}/`);
}

/** Whether a subpath (`""` or `"/..."`) stays strictly below its anchor without traversing up to or past it. */
function staysStrictlyInsideAnchor(rest: string): boolean {
	const comps: string[] = [];
	for (const comp of rest.split("/")) {
		if (comp === "" || comp === ".") continue;
		if (comp === "..") {
			if (comps.length === 0) return false;
			comps.pop();
		} else {
			comps.push(comp);
		}
	}
	while (comps.length > 0 && comps[comps.length - 1] === "*") comps.pop();
	return comps.length > 0;
}

function resolveTildeUser(user: string): string | undefined {
	const expanded = expanduser(`~${user}`);
	if (expanded.startsWith("/")) return expanded;
	try {
		const info = os.userInfo();
		if (info.username === user && info.homedir.startsWith("/")) return info.homedir;
	} catch {
		// No passwd entry for the current uid.
	}
	if (user === "root") return "/root";
	return undefined;
}

function isCatastrophicAbsolute(path: string, normHome: string | undefined, extraAnchor?: string): boolean {
	const norm = normalizeAbsolute(path);
	if (CATASTROPHIC_ROOTS.has(norm)) return true;
	if (normHome !== undefined && isSameOrAncestor(norm, normHome)) return true;
	if (extraAnchor !== undefined && isSameOrAncestor(norm, normalizeAbsolute(extraAnchor))) return true;
	return false;
}

function isCatastrophicRmTarget(input: string, cwd?: string): boolean {
	if (input === "" || !"/~$".includes(input[0])) return false;
	const rawHome = expanduser("~");
	const normHome = rawHome.startsWith("/") ? normalizeAbsolute(rawHome) : undefined;

	if (input[0] === "/") return isCatastrophicAbsolute(input, normHome);

	if (input[0] === "~") {
		const slash = input.indexOf("/", 1);
		const end = slash < 0 ? input.length : slash;
		const tag = input.slice(1, end);
		const rest = input.slice(end);
		if (tag === "") {
			if (!rawHome.startsWith("/")) return !staysStrictlyInsideAnchor(rest);
			return isCatastrophicAbsolute(joinAnchor(rawHome, rest), normHome);
		}
		if (tag === "+") {
			const base = cwd?.startsWith("/") ? cwd : process.cwd();
			return isCatastrophicAbsolute(joinAnchor(base, rest), normHome);
		}
		const userHome = resolveTildeUser(tag);
		if (userHome === undefined) return !staysStrictlyInsideAnchor(rest);
		return isCatastrophicAbsolute(joinAnchor(userHome, rest), normHome, userHome);
	}

	const homePrefix =
		input === "$HOME" || input.startsWith("$HOME/")
			? "$HOME"
			: input === HOME_BRACE || input.startsWith(`${HOME_BRACE}/`)
				? HOME_BRACE
				: undefined;
	if (homePrefix !== undefined) {
		const rest = input.slice(homePrefix.length);
		if (!rawHome.startsWith("/")) return !staysStrictlyInsideAnchor(rest);
		return isCatastrophicAbsolute(joinAnchor(rawHome, rest), normHome);
	}
	const modMatch = HOME_VAR_MOD_RE.exec(input);
	if (modMatch) return !staysStrictlyInsideAnchor(input.slice(modMatch[0].length));
	return false;
}

export function catastrophicRmTarget(input: string): boolean {
	return isCatastrophicRmTarget(input);
}

const ENV_SAFE_SUFFIXES = [".example", ".sample", ".template", ".dist"];
const ENV_GLOB_RE = /^\.env(?=[*?[])/i;
const GLOB_MAGIC_RE = /[*?[]/;
const DIGITS_RE = /^\d+$/;
const SHELL_C_OPT_RE = /^[-+][A-Za-z]*c[A-Za-z]*$/;
const REDIRECT_OPS = new Set([">", ">>", ">|", "&>", ">&", "&>>", "<", "<>", "<<", "<<-", "<<<", "<&"]);
const FD_REDIRECT_OPS = new Set([">", ">>", ">|", "<", "<>", ">&", "<&"]);

const DIRECT_READ_CMDS = new Set([
	"cat",
	"tac",
	"head",
	"tail",
	"less",
	"more",
	"bat",
	"batcat",
	"nl",
	"od",
	"hexdump",
	"hd",
	"xxd",
	"strings",
	"base64",
	"base32",
	"cut",
	"sort",
	"uniq",
	"fold",
	"rev",
	"paste",
	"comm",
	"diff",
	"cmp",
	"wc",
	"zcat",
	"bzcat",
	"xzcat",
	"pr",
	"fmt",
	"expand",
	"unexpand",
	"column",
	"shuf",
	"source",
	".",
]);

const DIRECT_VALUE_OPTS = new Map<string, Set<string>>([
	["head", new Set(["-n", "-c", "--lines", "--bytes"])],
	["tail", new Set(["-n", "-c", "--lines", "--bytes"])],
	["cut", new Set(["-b", "-c", "-d", "-f", "--bytes", "--characters", "--delimiter", "--fields"])],
	["sort", new Set(["-o", "--output", "-T", "--temporary-directory", "-t", "--field-separator", "-k", "--key", "-S"])],
	["uniq", new Set(["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars", "--group"])],
	["od", new Set(["-A", "-j", "-N", "-S", "-t", "-w"])],
	["xxd", new Set(["-c", "-g", "-l", "-o", "-s"])],
	["nl", new Set(["-b", "-d", "-f", "-h", "-i", "-l", "-n", "-s", "-v", "-w"])],
	["strings", new Set(["-n", "-t", "-e"])],
	["base64", new Set(["-w", "--wrap"])],
	["base32", new Set(["-w", "--wrap"])],
	["fold", new Set(["-w", "--width"])],
	["paste", new Set(["-d", "--delimiters"])],
	["diff", new Set(["-U", "-C", "-L", "-x", "-X", "-S", "--label", "--exclude"])],
	["bat", new Set(["-l", "--language", "-r", "--line-range", "--theme", "--style"])],
	["batcat", new Set(["-l", "--language", "-r", "--line-range", "--theme", "--style"])],
]);

interface PatternCmdSpec {
	valueShort: string;
	valueLong: Set<string>;
	scriptShort: string;
	scriptLong: Set<string>;
	scriptFileShort: string;
	scriptFileLong: Set<string>;
	extraFileShort?: string;
	extraFileLong?: Set<string>;
	twoArgFileLong?: Set<string>;
	twoArgValueLong?: Set<string>;
	noScriptLong?: Set<string>;
	subcommands?: Set<string>;
}

const GREP_SPEC: PatternCmdSpec = {
	valueShort: "ABCmdD",
	valueLong: new Set([
		"--after-context",
		"--before-context",
		"--context",
		"--max-count",
		"--directories",
		"--devices",
		"--label",
		"--binary-files",
		"--exclude",
		"--exclude-dir",
		"--include",
	]),
	scriptShort: "e",
	scriptLong: new Set(["--regexp"]),
	scriptFileShort: "f",
	scriptFileLong: new Set(["--file"]),
	extraFileLong: new Set(["--exclude-from"]),
};

const RG_SPEC: PatternCmdSpec = {
	valueShort: "ABCmgtTjMdEr",
	valueLong: new Set([
		"--after-context",
		"--before-context",
		"--context",
		"--max-count",
		"--glob",
		"--iglob",
		"--type",
		"--type-not",
		"--type-add",
		"--type-clear",
		"--threads",
		"--max-columns",
		"--max-depth",
		"--max-filesize",
		"--encoding",
		"--replace",
		"--path-separator",
		"--field-context-separator",
		"--field-match-separator",
		"--context-separator",
		"--colors",
		"--color",
		"--engine",
		"--sort",
		"--sortr",
		"--pre",
		"--pre-glob",
		"--hostname-bin",
	]),
	scriptShort: "e",
	scriptLong: new Set(["--regexp"]),
	scriptFileShort: "f",
	scriptFileLong: new Set(["--file"]),
	extraFileLong: new Set(["--ignore-file"]),
	noScriptLong: new Set(["--files"]),
};

const AG_SPEC: PatternCmdSpec = {
	valueShort: "ABCGmW",
	valueLong: new Set([
		"--after",
		"--before",
		"--context",
		"--depth",
		"--ignore",
		"--ignore-dir",
		"--type",
		"--file-search-regex",
		"--max-count",
	]),
	scriptShort: "e",
	scriptLong: new Set(["--regexp"]),
	scriptFileShort: "",
	scriptFileLong: new Set(),
};

const SED_SPEC: PatternCmdSpec = {
	valueShort: "l",
	valueLong: new Set(["--line-length"]),
	scriptShort: "e",
	scriptLong: new Set(["--expression"]),
	scriptFileShort: "f",
	scriptFileLong: new Set(["--file"]),
};

const AWK_SPEC: PatternCmdSpec = {
	valueShort: "FvW",
	valueLong: new Set(["--field-separator", "--assign"]),
	scriptShort: "",
	scriptLong: new Set(),
	scriptFileShort: "fE",
	scriptFileLong: new Set(["--file", "--exec"]),
	extraFileShort: "i",
	extraFileLong: new Set(["--include"]),
};

const JQ_SPEC: PatternCmdSpec = {
	valueShort: "Lop",
	valueLong: new Set(["--indent", "--library-path", "--output-format", "--input-format"]),
	scriptShort: "",
	scriptLong: new Set(),
	scriptFileShort: "f",
	scriptFileLong: new Set(["--from-file"]),
	twoArgFileLong: new Set(["--slurpfile", "--rawfile", "--argfile"]),
	twoArgValueLong: new Set(["--arg", "--argjson"]),
};

const YQ_SPEC: PatternCmdSpec = {
	...JQ_SPEC,
	subcommands: new Set(["eval", "e", "eval-all", "ea"]),
};

const PATTERN_CMDS = new Map<string, PatternCmdSpec>([
	["grep", GREP_SPEC],
	["egrep", GREP_SPEC],
	["fgrep", GREP_SPEC],
	["rg", RG_SPEC],
	["ag", AG_SPEC],
	["ack", AG_SPEC],
	["sed", SED_SPEC],
	["awk", AWK_SPEC],
	["gawk", AWK_SPEC],
	["mawk", AWK_SPEC],
	["nawk", AWK_SPEC],
	["jq", JQ_SPEC],
	["yq", YQ_SPEC],
]);

const COPY_VALUE_OPTS = new Map<string, Set<string>>([
	[
		"cp",
		new Set(["-t", "--target-directory", "-S", "--suffix", "--sparse", "--preserve", "--no-preserve", "--context"]),
	],
	["mv", new Set(["-S", "--suffix"])],
	["scp", new Set(["-c", "-F", "-i", "-J", "-l", "-o", "-P", "-S"])],
	[
		"rsync",
		new Set([
			"-e",
			"--rsh",
			"--exclude",
			"--include",
			"--bwlimit",
			"--chmod",
			"--chown",
			"--compare-dest",
			"--copy-dest",
			"--link-dest",
			"--log-file",
			"--temp-dir",
			"--backup-dir",
			"--suffix",
			"--max-size",
			"--min-size",
			"--timeout",
			"--port",
			"--address",
		]),
	],
]);

const RSYNC_FILE_OPTS = new Set(["--files-from", "--exclude-from", "--include-from", "--password-file"]);

function resolveSecretReadPath(raw: string, cwd: string): string | undefined {
	if (raw === "" || raw === "-" || raw.includes("\0")) return undefined;
	let candidate = raw;
	if (raw === "$HOME" || raw.startsWith("$HOME/")) {
		candidate = expanduser("~").replace(/\/+$/, "") + raw.slice("$HOME".length) || "/";
	} else if (raw === HOME_BRACE || raw.startsWith(`${HOME_BRACE}/`)) {
		candidate = expanduser("~").replace(/\/+$/, "") + raw.slice(HOME_BRACE.length) || "/";
	} else if (raw === "~+" || raw.startsWith("~+/")) {
		candidate = (cwd || process.cwd()).replace(/\/+$/, "") + raw.slice(2) || "/";
	} else if (raw.startsWith("~")) {
		candidate = expanduser(raw);
	}
	return abspath(isabs(candidate) ? candidate : join(cwd || process.cwd(), candidate));
}

/** Deny finding when a Bash path or glob target resolves to a secret denied by the Read guard. */
export function secretReadFinding(raw: string, cwd: string): Finding | undefined {
	const abs = resolveSecretReadPath(raw, cwd);
	if (abs === undefined) return undefined;
	if (isReadDenied(abs)) return ["deny", `leitura de segredo bloqueada: ${abs}`, "secret.bash-read"];
	if (GLOB_MAGIC_RE.test(abs)) {
		const base = basename(abs).toLowerCase();
		if (ENV_GLOB_RE.test(base) && !ENV_SAFE_SUFFIXES.some((s) => base.endsWith(s))) {
			return ["deny", `leitura de segredo bloqueada: ${abs}`, "secret.bash-read"];
		}
		for (const match of globPaths(abs)) {
			if (isReadDenied(match)) return ["deny", `leitura de segredo bloqueada: ${match}`, "secret.bash-read"];
		}
	}
	return undefined;
}

/** `args` without redirection operators and their targets. */
export function stripRedirects(args: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const token = args[i];
		if (REDIRECT_OPS.has(token)) {
			if (FD_REDIRECT_OPS.has(token) && out.length > 0 && DIGITS_RE.test(out[out.length - 1])) out.pop();
			i++;
			continue;
		}
		out.push(token);
	}
	return out;
}

function patternCmdOperands(args: string[], spec: PatternCmdSpec): string[] {
	const files: string[] = [];
	const positionals: string[] = [];
	let hasScript = false;
	let dd = false;
	let skippedSubcommand = false;

	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (dd || a === "-" || !a.startsWith("-")) {
			if (!dd && !hasScript && !skippedSubcommand && positionals.length === 0 && spec.subcommands?.has(a)) {
				skippedSubcommand = true;
				continue;
			}
			positionals.push(a);
			continue;
		}
		if (a === "--") {
			dd = true;
			continue;
		}
		if (a.startsWith("--")) {
			const eqAt = a.indexOf("=");
			const key = eqAt < 0 ? a : a.slice(0, eqAt);
			const val = eqAt < 0 ? undefined : a.slice(eqAt + 1);
			if (spec.noScriptLong?.has(key)) {
				hasScript = true;
			} else if (spec.scriptLong.has(key)) {
				hasScript = true;
				if (val === undefined && i + 1 < args.length) i++;
			} else if (spec.scriptFileLong.has(key)) {
				hasScript = true;
				const f = val ?? (i + 1 < args.length ? args[++i] : undefined);
				if (f !== undefined) files.push(f);
			} else if (spec.extraFileLong?.has(key)) {
				const f = val ?? (i + 1 < args.length ? args[++i] : undefined);
				if (f !== undefined) files.push(f);
			} else if (spec.twoArgFileLong?.has(key)) {
				if (val === undefined && i + 1 < args.length) i++;
				if (i + 1 < args.length) files.push(args[++i]);
			} else if (spec.twoArgValueLong?.has(key)) {
				if (val === undefined && i + 1 < args.length) i++;
				if (i + 1 < args.length) i++;
			} else if (spec.valueLong.has(key)) {
				if (val === undefined && i + 1 < args.length) i++;
			}
			continue;
		}
		const chars = a.slice(1);
		for (let j = 0; j < chars.length; j++) {
			const c = chars[j];
			const rest = chars.slice(j + 1);
			if (spec.scriptShort.includes(c)) {
				hasScript = true;
				if (rest === "" && i + 1 < args.length) i++;
				break;
			}
			if (spec.scriptFileShort.includes(c)) {
				hasScript = true;
				if (rest !== "") files.push(rest);
				else if (i + 1 < args.length) files.push(args[++i]);
				break;
			}
			if (spec.extraFileShort?.includes(c)) {
				if (rest !== "") files.push(rest);
				else if (i + 1 < args.length) files.push(args[++i]);
				break;
			}
			if (spec.valueShort.includes(c)) {
				if (rest === "" && i + 1 < args.length) i++;
				break;
			}
		}
	}
	return [...files, ...(hasScript ? positionals : positionals.slice(1))];
}

function directReadOperands(name: string, args: string[]): string[] {
	const valueOpts = DIRECT_VALUE_OPTS.get(name);
	const files: string[] = [];
	const positionals: string[] = [];
	let dd = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (dd || a === "-" || !a.startsWith("-")) {
			positionals.push(a);
			continue;
		}
		if (a === "--") {
			dd = true;
			continue;
		}
		if (a.startsWith("--files0-from=")) {
			files.push(a.slice("--files0-from=".length));
			continue;
		}
		if (a === "--files0-from" && i + 1 < args.length) {
			files.push(args[++i]);
			continue;
		}
		if (name === "diff" && a.startsWith("--exclude-from=")) {
			files.push(a.slice("--exclude-from=".length));
			continue;
		}
		if (name === "diff" && a === "--exclude-from" && i + 1 < args.length) {
			files.push(args[++i]);
			continue;
		}
		if (valueOpts?.has(a) && i + 1 < args.length) i++;
	}
	return name === "uniq" || name === "source" || name === "."
		? [...files, ...positionals.slice(0, 1)]
		: [...files, ...positionals];
}

function copyReadOperands(name: string, args: string[]): string[] {
	const valueOpts = COPY_VALUE_OPTS.get(name) ?? new Set<string>();
	const files: string[] = [];
	const positionals: string[] = [];
	let hasTargetDir = false;
	let dd = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (dd || a === "-" || !a.startsWith("-")) {
			positionals.push(a);
			continue;
		}
		if (a === "--") {
			dd = true;
			continue;
		}
		if (name === "cp" || name === "mv") {
			if (a === "--target-directory" || a.startsWith("--target-directory=")) {
				hasTargetDir = true;
				if (!a.includes("=") && i + 1 < args.length) i++;
				continue;
			}
			if (!a.startsWith("--") && a.slice(1).includes("t")) {
				hasTargetDir = true;
				if (a.endsWith("t") && i + 1 < args.length) i++;
				continue;
			}
		}
		if (name === "rsync") {
			const eqAt = a.indexOf("=");
			const key = eqAt < 0 ? a : a.slice(0, eqAt);
			if (RSYNC_FILE_OPTS.has(key)) {
				const f = eqAt >= 0 ? a.slice(eqAt + 1) : i + 1 < args.length ? args[++i] : undefined;
				if (f !== undefined) files.push(f);
				continue;
			}
		}
		if (valueOpts.has(a) && i + 1 < args.length) i++;
	}
	if ((name === "cp" || name === "mv") && hasTargetDir) return [...files, ...positionals];
	return [...files, ...(positionals.length >= 2 ? positionals.slice(0, -1) : [])];
}

function shellScriptFileOperands(rawArgs: string[]): string[] {
	if (rawArgs.includes("<<<")) return [];
	const args = stripRedirects(rawArgs);
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--") return i + 1 < args.length ? [args[i + 1]] : [];
		if (SHELL_C_OPT_RE.test(a)) return [];
		if ((a === "-o" || a === "+o") && i + 1 < args.length) {
			i++;
			continue;
		}
		if ((a.startsWith("-") || a.startsWith("+")) && a.length > 1) continue;
		return [a];
	}
	return [];
}

function readFileOperands(name: string, rawArgs: string[]): string[] {
	if (SHELLS.has(name)) return shellScriptFileOperands(rawArgs);
	const args = stripRedirects(rawArgs);
	if (name === "dd") return args.filter((a) => a.startsWith("if=")).map((a) => a.slice(3));
	const patternSpec = PATTERN_CMDS.get(name);
	if (patternSpec) return patternCmdOperands(args, patternSpec);
	// mv moves a secret out of the Read guard's reach as cp copies it: both read their sources.
	if (name === "cp" || name === "mv" || name === "scp" || name === "rsync") return copyReadOperands(name, args);
	if (DIRECT_READ_CMDS.has(name)) return directReadOperands(name, args);
	return [];
}

/** Targets of `kill` without the signal spec (-9, -KILL, -s X, -n X, --). */
function killTargets(args: string[]): Set<string> {
	let i = 0;
	if (args.length > 0 && ["-s", "-n", "--signal"].includes(args[0])) i = 2;
	else if (args.length > 0 && args[0].startsWith("-") && args[0] !== "--") i = 1;
	if (i < args.length && args[i] === "--") i++;
	return new Set(args.slice(i));
}

/** Findings of the command `name` with `args`; `top` is the whole shell line (a self-matching `pkill -f` denies), `cwd` the repository. */
export function commandFindings(name: string, args: string[], top: string, cwd: string): Finding[] {
	const found: Finding[] = [];
	const flags = shortFlags(args);
	const positional = args.filter((a) => !a.startsWith("-"));
	if (name === "rm") {
		const rec = hasAny(flags, "-r", "-R") || longOpt(flags, "--recursive");
		const force = flags.has("-f") || longOpt(flags, "--force");
		if (rec && force) found.push(["deny", "rm recursivo forçado"]);
		else if (rec) found.push(["ask", "rm recursivo"]);
		if (rec && positional.some((target) => isCatastrophicRmTarget(target, cwd)))
			found.push(["deny", "rm recursivo em diretório raiz, home ou sistema"]);
	} else if (name.startsWith("mkfs")) {
		found.push(["deny", "formatação de sistema de arquivos"]);
	} else if (name === "dd" && args.some((a) => a.startsWith("of=") && devBlocked(a.slice(3), cwd))) {
		found.push(["deny", "dd escrevendo em dispositivo"]);
	} else if (name === "tee" && positional.some((target) => devBlocked(target, cwd))) {
		found.push(["deny", "tee escrevendo em dispositivo de bloco"]);
	} else if (
		(name === "cp" || name === "mv") &&
		((positional.length > 0 && devBlocked(positional[positional.length - 1], cwd)) ||
			targetDirs(args).some((dir) => devBlocked(dir, cwd)))
	) {
		found.push(["deny", `${name} escrevendo em dispositivo de bloco`]);
	} else if (name === "wipefs" && hasAny(flags, "-a", "--all", "-o", "--offset")) {
		found.push(["deny", "wipefs apagando assinaturas"]);
	} else if (name === "cryptsetup" && positional.some((p) => ["luksFormat", "erase", "luksErase"].includes(p))) {
		found.push(["deny", "cryptsetup destruindo cabeçalho LUKS"]);
	} else if (name === "blkdiscard") {
		found.push(["deny", "blkdiscard apaga o dispositivo"]);
	} else if (name === "sgdisk" && hasAny(flags, "-Z", "-z", "--zap-all", "--zap")) {
		found.push(["deny", "sgdisk apagando tabela de partições"]);
	} else if (name === "parted" && positional.some((p) => p === "mklabel" || p === "mktable")) {
		found.push(["deny", "parted mklabel apaga a tabela de partições"]);
	} else if (
		name === "sfdisk" &&
		positional.some((a) => a.startsWith("/dev/")) &&
		![...flags].some((f) => SFDISK_READ_FLAGS.has(f))
	) {
		found.push(["deny", "sfdisk reescrevendo tabela de partições"]);
	} else if (POWER_CMDS.has(name) && !flags.has("-c")) {
		found.push(["deny", `${name} desliga/reinicia a máquina`]);
	} else if (name === "systemctl" && positional.some((p) => SYSTEMCTL_POWER.has(p))) {
		found.push(["deny", "systemctl desliga/reinicia a máquina"]);
	} else if (
		(name === "init" || name === "telinit") &&
		positional.length > 0 &&
		(positional[0] === "0" || positional[0] === "6")
	) {
		found.push(["deny", `${name} desliga/reinicia a máquina`]);
	} else if (name === "chmod" || name === "chown" || name === "chgrp") {
		const rec = flags.has("-R") || flags.has("--recursive");
		if (rec && positional.some((a) => normPath(a) === "/")) found.push(["deny", `${name} recursivo na raiz`]);
		else if (rec) found.push(["ask", `${name} recursivo`]);
	} else if (name === "shred") {
		found.push(["ask", "shred"]);
	} else if (name === "kill" || name === "pkill" || name === "killall") {
		if (
			args.some((a) => a === "-9" || a === "-KILL" || a === "-SIGKILL") ||
			(args.includes("-s") && args.some((a) => a === "KILL" || a === "9"))
		)
			found.push(["ask", "kill -9"]);
		if (name === "kill") {
			const targets = killTargets(args);
			if (targets.has("-1") || targets.has("1")) found.push(["deny", "kill em todos os processos ou no PID 1"]);
		}
		const pattern = name === "pkill" ? fullMatchPattern(args) : undefined;
		if (pattern && matchesSelf(pattern, top)) found.push(["deny", selfKillMessage("pkill")]);
	} else if (name === "docker" || name === "podman") {
		if (args.some((a) => a === "rm" || a === "rmi" || a === "prune"))
			found.push(["ask", `${name} removendo recursos`]);
	} else if (["npm", "pnpm", "yarn", "bun"].includes(name) && positional.includes("publish")) {
		found.push(["ask", `${name} publish`]);
	} else if (name === "git") {
		found.push(...checkGit(args, cwd));
	} else if (
		name === "gh" &&
		positional.includes("pr") &&
		positional.includes("merge") &&
		args.some((a) => a === "--admin" || a.startsWith("--admin="))
	) {
		found.push(["deny", "gh pr merge --admin contorna a proteção de branch"]);
	}
	for (const target of readFileOperands(name, args)) {
		const hit = secretReadFinding(target, cwd);
		if (hit) found.push(hit);
	}
	return found;
}
