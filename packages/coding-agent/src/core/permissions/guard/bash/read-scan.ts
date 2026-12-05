/**
 * Secret-read scanner for Bash command segments (Breach 1 fix).
 *
 * Inspects only actual file-read positions so literal text and regex patterns never
 * false-positive (`echo .env >> .gitignore` and `grep .env .gitignore` stay allowed,
 * while `cat ~/.ssh/id_rsa`, `head .env`, `cat < ~/.aws/credentials`, `grep SECRET .env`,
 * `curl -d @.env ...`, `dd if=~/.ssh/id_rsa`, `source .env`, and `find ~/.ssh` return deny).
 */

import type { Finding } from "../lex/tokens.ts";
import { globPaths } from "../modes/glob.ts";
import { abspath, basename, expanduser, isabs, join, realpath } from "../py-path.ts";
import { readDenied } from "../rules/read.ts";
import { QUOTED_PUNCT } from "../shlex.ts";

const GLOB_LIMIT = 200;
const INPUT_REDIRECTS = new Set(["<", "<>"]);
const ALL_REDIRECTS = new Set(["<", "<>", "<<", "<<<", ">", ">>", ">|", "&>", ">&", "&>>"]);

const READ_CONTENT_CMDS = new Set([
	"cat",
	"head",
	"tail",
	"less",
	"more",
	"nl",
	"bat",
	"batcat",
	"tac",
	"rev",
	"strings",
	"base64",
	"base32",
	"xxd",
	"hexdump",
	"hd",
	"od",
	"wc",
	"sort",
	"uniq",
	"cut",
	"tr",
	"fold",
	"fmt",
	"pr",
	"column",
	"diff",
	"cmp",
	"comm",
	"paste",
	"join",
	"md5sum",
	"sha1sum",
	"sha256sum",
	"sha512sum",
	"shasum",
	"cksum",
	"b2sum",
	"file",
	"stat",
	"readlink",
	"realpath",
	"cp",
	"mv",
	"ln",
	"scp",
	"rsync",
	"tar",
	"zip",
	"gzip",
	"bzip2",
	"xz",
	"zstd",
	"zcat",
	"bzcat",
	"xzcat",
	"zgrep",
	"envsubst",
	"openssl",
]);

const GREP_CMDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);
const SED_CMDS = new Set(["sed", "gsed"]);
const AWK_CMDS = new Set(["awk", "gawk", "mawk", "nawk"]);
const JQ_CMDS = new Set(["jq", "yq"]);
const INTERP_CMDS = new Set(["python", "python3", "node", "perl", "ruby"]);

const GREP_VALUE_OPTS = new Set([
	"-m",
	"-A",
	"-B",
	"-C",
	"-g",
	"-t",
	"-T",
	"-d",
	"-D",
	"-M",
	"--max-count",
	"--max-depth",
	"--after-context",
	"--before-context",
	"--context",
	"--glob",
	"--iglob",
	"--type",
	"--type-not",
	"--color",
	"--exclude",
	"--include",
	"--exclude-dir",
	"--encoding",
	"--threads",
	"-j",
]);

const GENERAL_VALUE_OPTS = new Set([
	"-n",
	"-c",
	"-d",
	"-f",
	"-t",
	"-k",
	"-o",
	"-b",
	"-w",
	"-s",
	"-m",
	"-l",
	"-C",
	"-T",
	"-I",
	"-p",
	"-u",
	"-S",
	"-g",
	"-a",
	"-W",
	"-L",
	"--lines",
	"--bytes",
	"--delimiter",
	"--fields",
	"--output",
	"--target-directory",
	"--format",
	"--separator",
	"--width",
	"--columns",
	"--directory",
]);

const CURL_DATA_OPTS = new Set([
	"-d",
	"--data",
	"--data-raw",
	"--data-binary",
	"--data-urlencode",
	"--data-ascii",
	"--json",
]);

const CURL_FILE_OPTS = new Set(["-T", "--upload-file", "-K", "--config", "--netrc-file"]);
const WGET_FILE_OPTS = new Set(["--post-file", "--body-file", "--config", "--load-cookies", "-i", "--input-file"]);
const HOME_VAR_RE = /^(\$\{HOME\}|\$HOME)(?=\/|$)/;
const hasGlob = (s: string): boolean => /[*?[]/.test(s);

function expandHomeVar(raw: string): string {
	if (HOME_VAR_RE.test(raw)) return raw.replace(HOME_VAR_RE, expanduser("~"));
	return raw;
}

/** Checks one candidate file path (plus its realpath and bounded glob matches) against `readDenied`. */
export function checkReadOperand(raw: string, cwd: string): Finding | undefined {
	// A quoted punctuation-only word (`';'`) is the literal argument the shell passes, without the shlex marker.
	const cleaned = (raw.startsWith(QUOTED_PUNCT) ? raw.slice(QUOTED_PUNCT.length) : raw).trim();
	if (cleaned === "" || cleaned === "-" || /^https?:\/\//i.test(cleaned)) return undefined;
	const homeExpanded = expandHomeVar(cleaned);
	const expanded = homeExpanded.startsWith("~") ? expanduser(homeExpanded) : homeExpanded;
	const abs = abspath(isabs(expanded) ? expanded : join(cwd || process.cwd(), expanded));
	if (readDenied(abs) || readDenied(realpath(abs))) {
		return ["deny", `leitura de segredo bloqueada: ${abs}`];
	}
	if (hasGlob(expanded)) {
		const matches = globPaths(abs).slice(0, GLOB_LIMIT);
		for (const m of matches) {
			if (readDenied(m) || readDenied(realpath(m))) {
				return ["deny", `leitura de segredo bloqueada: ${m}`];
			}
		}
	}
	return undefined;
}

/** Removes redirection operator + target pairs from `args` so they do not pollute operand positions. */
function stripRedirects(args: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const tok = args[i];
		if (ALL_REDIRECTS.has(tok)) {
			i++;
			continue;
		}
		// Skip bare fd number immediately preceding a redirect operator (e.g. `0 < file`, `2 >& 1`).
		if (/^\d+$/.test(tok) && i + 1 < args.length && ALL_REDIRECTS.has(args[i + 1])) {
			i += 2;
			continue;
		}
		out.push(tok);
	}
	return out;
}

/** The local path of a `file:` URL (curl reads it like `cat`), or undefined for any other word. */
function fileUrlPath(value: string): string | undefined {
	const path = /^file:(?:\/\/(?:localhost)?)?(\/.*)$/i.exec(value)?.[1];
	if (path === undefined) return undefined;
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}

function scanCurl(args: string[], cwd: string): Finding[] {
	const found: Finding[] = [];
	const pushIfDenied = (candidate: string) => {
		const hit = checkReadOperand(candidate, cwd);
		if (hit) found.push(hit);
	};
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const eq = a.indexOf("=");
		const key = eq >= 0 ? a.slice(0, eq) : a;
		const val = eq >= 0 ? a.slice(eq + 1) : args[i + 1];

		const urlPath = fileUrlPath(key === "--url" && val !== undefined ? val : a);
		if (urlPath !== undefined) {
			pushIfDenied(urlPath);
			if (key === "--url" && eq < 0) i++;
			continue;
		}
		if (a.startsWith("-d@")) {
			pushIfDenied(a.slice(3));
			continue;
		}
		if (CURL_DATA_OPTS.has(key) && val !== undefined) {
			if (val.startsWith("@")) pushIfDenied(val.slice(1));
			if (eq < 0) i++;
			continue;
		}
		if ((key === "-F" || key === "--form" || key === "--form-string") && val !== undefined) {
			const match = /=[@<]([^;]+)/.exec(val);
			if (match?.[1]) pushIfDenied(match[1]);
			if (eq < 0) i++;
			continue;
		}
		if (CURL_FILE_OPTS.has(key) && val !== undefined) {
			pushIfDenied(val);
			if (eq < 0) i++;
			continue;
		}
		if ((key === "-b" || key === "--cookie") && val !== undefined) {
			if (!val.includes("=")) pushIfDenied(val);
			if (eq < 0) i++;
		}
	}
	return found;
}

function scanWget(args: string[], cwd: string): Finding[] {
	const found: Finding[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const eq = a.indexOf("=");
		const key = eq >= 0 ? a.slice(0, eq) : a;
		if (!WGET_FILE_OPTS.has(key)) continue;
		const val = eq >= 0 ? a.slice(eq + 1) : args[i + 1];
		if (val !== undefined) {
			const hit = checkReadOperand(val, cwd);
			if (hit) found.push(hit);
		}
		if (eq < 0) i++;
	}
	return found;
}

function scanPatternFirst(name: string, args: string[], cwd: string): Finding[] {
	const found: Finding[] = [];
	const pushIfDenied = (candidate: string) => {
		const hit = checkReadOperand(candidate, cwd);
		if (hit) found.push(hit);
	};
	let hasPattern = false;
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
		const eq = a.indexOf("=");
		const key = eq >= 0 ? a.slice(0, eq) : a;
		const val = eq >= 0 ? a.slice(eq + 1) : args[i + 1];

		if (key === "-e" || key === "--regexp" || key === "--expression") {
			hasPattern = true;
			if (eq < 0) i++;
			continue;
		}
		if (key === "-f" || key === "--file" || key === "--from-file") {
			hasPattern = true;
			if (val !== undefined) pushIfDenied(val);
			if (eq < 0) i++;
			continue;
		}
		if (JQ_CMDS.has(name) && (key === "--rawfile" || key === "--slurpfile")) {
			if (i + 2 < args.length) pushIfDenied(args[i + 2]);
			i += 2;
			continue;
		}
		if (JQ_CMDS.has(name) && (key === "--arg" || key === "--argjson")) {
			i += 2;
			continue;
		}
		if (GREP_CMDS.has(name) && GREP_VALUE_OPTS.has(key)) {
			if (eq < 0) i++;
			continue;
		}
		if (AWK_CMDS.has(name) && (key === "-F" || key === "-v")) {
			if (eq < 0) i++;
		}
	}

	const fileArgs = hasPattern ? positionals : positionals.slice(1);
	for (const operand of fileArgs) pushIfDenied(operand);
	return found;
}

function scanInterpreter(args: string[], cwd: string): Finding[] {
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "-c" || a === "-e" || a === "-m" || a === "--eval") return [];
		if (a === "--") {
			const next = args[i + 1];
			if (!next) return [];
			const hit = checkReadOperand(next, cwd);
			return hit ? [hit] : [];
		}
		if (a.startsWith("-")) continue;
		const hit = checkReadOperand(a, cwd);
		return hit ? [hit] : [];
	}
	return [];
}

function scanReadContent(name: string, args: string[], cwd: string): Finding[] {
	const found: Finding[] = [];
	const pushIfDenied = (candidate: string) => {
		const hit = checkReadOperand(candidate, cwd);
		if (hit) found.push(hit);
	};
	let dd = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (dd || a === "-" || !a.startsWith("-")) {
			pushIfDenied(a);
			continue;
		}
		if (a === "--") {
			dd = true;
			continue;
		}
		if (a.startsWith("--files-from=") || a.startsWith("--files0-from=")) {
			pushIfDenied(a.slice(a.indexOf("=") + 1));
			continue;
		}
		if (
			(a === "--files-from" || a === "--files0-from" || (name === "openssl" && a === "-in")) &&
			i + 1 < args.length
		) {
			pushIfDenied(args[++i]);
			continue;
		}
		if (name === "tar" && /^-[A-Za-z]*f$/.test(a) && i + 1 < args.length) {
			// Skip archive path argument of `tar -czf out.tgz <inputs...>`.
			i++;
			continue;
		}
		if (GENERAL_VALUE_OPTS.has(a) && i + 1 < args.length) {
			i++;
		}
	}
	return found;
}

/**
 * Scans one Bash segment for secret-file reads across input redirections, `dd if=`,
 * `curl`/`wget` upload flags, `source`/`.`, `find` roots, pattern-first commands,
 * interpreters, and file-content readers.
 */
export function scanSegmentReads(argv: string[], real: string[], cwd: string): Finding[] {
	const found: Finding[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (INPUT_REDIRECTS.has(argv[i]) && i + 1 < argv.length) {
			const hit = checkReadOperand(argv[i + 1], cwd);
			if (hit) found.push(hit);
		}
	}
	if (real.length === 0) return found;

	const name = basename(real[0]);
	const args = stripRedirects(real.slice(1));

	if (name === "dd") {
		for (const a of args) {
			if (a.startsWith("if=")) {
				const hit = checkReadOperand(a.slice(3), cwd);
				if (hit) found.push(hit);
			}
		}
		return found;
	}
	if (name === "curl") {
		found.push(...scanCurl(args, cwd));
		return found;
	}
	if (name === "wget") {
		found.push(...scanWget(args, cwd));
		return found;
	}
	if (name === "source" || name === ".") {
		const target = args.find((a) => !a.startsWith("-"));
		if (target) {
			const hit = checkReadOperand(target, cwd);
			if (hit) found.push(hit);
		}
		return found;
	}
	if (name === "find") {
		for (const a of args) {
			if (a.startsWith("-") || a === "(" || a === "!") break;
			const hit = checkReadOperand(a, cwd);
			if (hit) found.push(hit);
		}
		return found;
	}
	if (GREP_CMDS.has(name) || SED_CMDS.has(name) || AWK_CMDS.has(name) || JQ_CMDS.has(name)) {
		found.push(...scanPatternFirst(name, args, cwd));
		return found;
	}
	if (INTERP_CMDS.has(name)) {
		found.push(...scanInterpreter(args, cwd));
		return found;
	}
	if (READ_CONTENT_CMDS.has(name)) {
		found.push(...scanReadContent(name, args, cwd));
	}
	return found;
}
