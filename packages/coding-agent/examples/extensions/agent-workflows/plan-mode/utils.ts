/**
 * Pure utility functions for plan mode.
 * Extracted for testability.
 */

// Destructive commands blocked in plan mode
const DESTRUCTIVE_PATTERNS = [
	/\brm\b/i,
	/\brmdir\b/i,
	/\bmv\b/i,
	/\bcp\b/i,
	/\bmkdir\b/i,
	/\btouch\b/i,
	/\bchmod\b/i,
	/\bchown\b/i,
	/\bchgrp\b/i,
	/\bln\b/i,
	/\btee\b/i,
	/\btruncate\b/i,
	/\bdd\b/i,
	/\bshred\b/i,
	/\bnpm\s+(install|uninstall|update|ci|link|publish)/i,
	/\bnpm\s+audit\s+fix\b/i,
	/\byarn\s+(add|remove|install|publish)/i,
	/\bpnpm\s+(add|remove|install|publish)/i,
	/\bpip\s+(install|uninstall)/i,
	/\bapt(-get)?\s+(install|remove|purge|update|upgrade)/i,
	/\bbrew\s+(install|uninstall|upgrade)/i,
	/\bgit\s+(add|commit|push|pull|merge|rebase|reset|checkout|branch\s+-[dD]|stash|cherry-pick|revert|tag|init|clone)/i,
	/\bsudo\b/i,
	/\bsu\b/i,
	/\bkill\b/i,
	/\bpkill\b/i,
	/\bkillall\b/i,
	/\breboot\b/i,
	/\bshutdown\b/i,
	/\bsystemctl\s+(start|stop|restart|enable|disable)/i,
	/\bservice\s+\S+\s+(start|stop|restart)/i,
	/\b(vim?|nano|emacs|code|subl)\b/i,
	/\b(eval|exec|source|sh|bash|zsh|dash|ksh|fish|perl|ruby|php|lua|xargs)\b/i,
].map(
	(pattern) =>
		// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- every pattern is one of the fixed literals above; only a `^\s*` anchor is prepended
		new RegExp(`^\\s*(?:${pattern.source})`, pattern.flags),
);

// Safe read-only commands allowed in plan mode
const SAFE_PATTERNS = [
	/^\s*cat\b/,
	/^\s*head\b/,
	/^\s*tail\b/,
	/^\s*less\b/,
	/^\s*more\b/,
	/^\s*grep\b/,
	/^\s*find\b/,
	/^\s*ls\b/,
	/^\s*pwd\b/,
	/^\s*echo\b/,
	/^\s*printf\b/,
	/^\s*wc\b/,
	/^\s*sort\b/,
	/^\s*uniq\b/,
	/^\s*diff\b/,
	/^\s*file\b/,
	/^\s*stat\b/,
	/^\s*du\b/,
	/^\s*df\b/,
	/^\s*tree\b/,
	/^\s*which\b/,
	/^\s*whereis\b/,
	/^\s*type\b/,
	/^\s*env\b/,
	/^\s*printenv\b/,
	/^\s*uname\b/,
	/^\s*whoami\b/,
	/^\s*id\b/,
	/^\s*date\b/,
	/^\s*cal\b/,
	/^\s*uptime\b/,
	/^\s*ps\b/,
	/^\s*top\b/,
	/^\s*htop\b/,
	/^\s*free\b/,
	/^\s*git\s+(status|log|diff|show|branch|remote|config\s+--get)/i,
	/^\s*git\s+ls-/i,
	/^\s*npm\s+(list|ls|view|info|search|outdated|audit)/i,
	/^\s*yarn\s+(list|info|why|audit)/i,
	/^\s*node\s+--version\s*$/i,
	/^\s*python3?\s+--version\s*$/i,
	/^\s*curl\s/i,
	/^\s*wget\s+-O\s*-/i,
	/^\s*jq\b/,
	/^\s*sed\s+-n/i,
	/^\s*awk\b/,
	/^\s*rg\b/,
	/^\s*fd\b/,
	/^\s*bat\b/,
	/^\s*eza\b/,
];

type Quote = "'" | '"' | "$'";

const SUBSTITUTION = /\$\(|`|<\(|>\(/;
const REDIRECT_PATTERNS = [/(^|[^<])>(?!>)/, />>/, /<>/];
const DEV_NULL_REDIRECT = /(?:&|\d{0,3})>>?[ \t]{0,8}\/dev\/null(?=\s|$)/g;
const DESCRIPTOR_REDIRECT = /\d{0,3}>&(?:\d{1,3}|-)(?=\s|$)/g;
const DOUBLE_QUOTE_ESCAPABLE = new Set(["$", "`", '"', "\\", "\n"]);

function quoteOpensAt(text: string, i: number): { quote: Quote; length: number } | undefined {
	const ch = text[i];
	if (ch === "'" || ch === '"') return { quote: ch, length: 1 };
	if (ch === "$" && text[i + 1] === "'") return { quote: "$'", length: 2 };
	return undefined;
}

const quoteEscapes = (quote: Quote): boolean => quote !== "'";
const quoteCloser = (quote: Quote): string => (quote === '"' ? '"' : "'");
const unquotedStep = (text: string, i: number): number => (text[i] === "\\" && i + 1 < text.length ? 2 : 1);

function stepInQuote(text: string, i: number, quote: Quote): { taken: number; closes: boolean } {
	if (text[i] === "\\" && quoteEscapes(quote) && i + 1 < text.length) return { taken: 2, closes: false };
	return { taken: 1, closes: text[i] === quoteCloser(quote) };
}

function separatorAt(command: string, i: number): number {
	const pair = command.slice(i, i + 2);
	if (pair === "&&" || pair === "||" || pair === "|&") return 2;
	const ch = command[i];
	if (ch === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) return 0;
	return ch === ";" || ch === "|" || ch === "&" || ch === "\n" ? 1 : 0;
}

function hasAnsiCNumericEscape(command: string): boolean {
	let quote: Quote | undefined;
	for (let i = 0; i < command.length; ) {
		if (quote === undefined) {
			const opened = quoteOpensAt(command, i);
			quote = opened?.quote;
			i += opened?.length ?? unquotedStep(command, i);
			continue;
		}
		if (quote === "$'" && command[i] === "\\" && /[xuU0-7c]/.test(command[i + 1] ?? "")) return true;
		const step = stepInQuote(command, i, quote);
		if (step.closes) quote = undefined;
		i += step.taken;
	}
	return false;
}

function splitSegments(command: string): string[] {
	const segments: string[] = [];
	let current = "";
	let quote: Quote | undefined;
	for (let i = 0; i < command.length; ) {
		if (quote !== undefined) {
			const step = stepInQuote(command, i, quote);
			current += command.slice(i, i + step.taken);
			if (step.closes) quote = undefined;
			i += step.taken;
			continue;
		}
		const opened = quoteOpensAt(command, i);
		const separator = opened === undefined ? separatorAt(command, i) : 0;
		const taken = opened?.length ?? (separator > 0 ? separator : unquotedStep(command, i));
		if (separator > 0) {
			segments.push(current);
			current = "";
		} else {
			current += command.slice(i, i + taken);
		}
		if (opened !== undefined) quote = opened.quote;
		i += taken;
	}
	if (quote !== undefined) return [];
	segments.push(current);
	return segments.map((s) => s.trim()).filter(Boolean);
}

function shellWords(segment: string): string[] {
	const words: string[] = [];
	let word: string | undefined;
	let quote: Quote | undefined;
	for (let i = 0; i < segment.length; ) {
		if (quote !== undefined) {
			const step = stepInQuote(segment, i, quote);
			if (step.taken === 2) {
				const next = segment[i + 1];
				const decoded = quote === '"' && !DOUBLE_QUOTE_ESCAPABLE.has(next) ? `\\${next}` : next;
				word = `${word ?? ""}${decoded}`;
			} else if (!step.closes) {
				word = `${word ?? ""}${segment[i]}`;
			}
			if (step.closes) quote = undefined;
			i += step.taken;
			continue;
		}
		const opened = quoteOpensAt(segment, i);
		if (opened !== undefined) {
			quote = opened.quote;
			word = word ?? "";
			i += opened.length;
			continue;
		}
		if (/\s/.test(segment[i])) {
			if (word !== undefined) words.push(word);
			word = undefined;
			i += 1;
			continue;
		}
		const taken = unquotedStep(segment, i);
		word = `${word ?? ""}${taken === 2 ? segment[i + 1] : segment[i]}`;
		i += taken;
	}
	if (word !== undefined) words.push(word);
	return words;
}

function withoutQuoted(segment: string): string {
	let bare = "";
	let quote: Quote | undefined;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (quote !== undefined) {
			if (ch === "\\" && quoteEscapes(quote)) i++;
			else if (ch === quoteCloser(quote)) quote = undefined;
			continue;
		}
		const opened = quoteOpensAt(segment, i);
		if (opened !== undefined) {
			quote = opened.quote;
			i += opened.length - 1;
		} else if (ch === "\\") {
			i++;
		} else {
			bare += ch;
		}
	}
	return bare;
}

function writesThroughRedirect(segment: string): boolean {
	const bare = withoutQuoted(segment).replace(DEV_NULL_REDIRECT, " ").replace(DESCRIPTOR_REDIRECT, " ");
	return REDIRECT_PATTERNS.some((pattern) => pattern.test(bare));
}

const FIND_UNSAFE_ACTIONS = /^-(exec|execdir|ok|okdir|delete|fls|fprint|fprint0|fprintf)$/i;

const CURL_UNSAFE_LONG_FLAGS = new Set([
	"--output",
	"--output-dir",
	"--remote-name",
	"--remote-name-all",
	"--remote-header-name",
	"--upload-file",
	"--data",
	"--data-ascii",
	"--data-binary",
	"--data-raw",
	"--data-urlencode",
	"--json",
	"--form",
	"--form-string",
	"--cookie-jar",
	"--dump-header",
	"--trace",
	"--trace-ascii",
	"--config",
]);

const READONLY_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isUnsafeCurlArgs(args: string[]): boolean {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") break;
		if (arg === "-X" || arg === "--request") {
			const method = args[i + 1]?.toUpperCase();
			if (!method || !READONLY_HTTP_METHODS.has(method)) return true;
			i += 1;
			continue;
		}
		if (arg.startsWith("--request=")) {
			const method = arg.slice("--request=".length).toUpperCase();
			if (!READONLY_HTTP_METHODS.has(method)) return true;
			continue;
		}
		if (arg.startsWith("--")) {
			const flag = arg.split("=")[0];
			if (CURL_UNSAFE_LONG_FLAGS.has(flag)) return true;
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1) {
			const cluster = arg.slice(1);
			if (cluster.startsWith("X")) {
				const method = cluster.slice(1).toUpperCase();
				if (!READONLY_HTTP_METHODS.has(method)) return true;
				continue;
			}
			if (/[oOJTdFcDK]/.test(cluster)) return true;
		}
	}
	return false;
}

const AWK_UNSAFE_PROGRAM_PATTERNS = [
	/\bsystem\s*\(/i,
	/\bgetline\b/i,
	/>>/,
	/\|&/,
	/(^|[^|])\|(?!\|)/,
	/\b(?:print|printf)\b[^;\n}]*>/i,
];

function isUnsafeAwkArgs(args: string[]): boolean {
	const programs: string[] = [];
	let seenPositionalProgram = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			if (!seenPositionalProgram && i + 1 < args.length) {
				programs.push(args[i + 1]);
			}
			break;
		}
		if (arg === "-e" || arg === "--source") {
			if (i + 1 < args.length) programs.push(args[++i]);
			continue;
		}
		if (arg.startsWith("--source=")) {
			programs.push(arg.slice("--source=".length));
			continue;
		}
		if (arg === "-F" || arg === "-v" || arg === "--field-separator" || arg === "--assign") {
			i += 1;
			continue;
		}
		if (arg.startsWith("--")) {
			const flag = arg.split("=")[0];
			if (flag === "--file" || flag === "--include" || flag === "--load" || flag === "--inplace") return true;
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1) {
			if (/[fil]/.test(arg.slice(1))) return true;
			continue;
		}
		if (!seenPositionalProgram) {
			seenPositionalProgram = true;
			programs.push(arg);
		}
	}
	return programs.some((program) => AWK_UNSAFE_PROGRAM_PATTERNS.some((pattern) => pattern.test(program)));
}

function sedScriptWritesOrExecs(script: string): boolean {
	let i = 0;
	const n = script.length;
	while (i < n) {
		while (i < n && /[\s;{}]/.test(script[i])) i++;
		if (i >= n) break;
		// Skip address prefix (line numbers, $, ranges, /regex/, !).
		while (i < n) {
			if (/[\s0-9$,~+!]/.test(script[i])) {
				i++;
				continue;
			}
			if (script[i] === "/") {
				i++;
				while (i < n && script[i] !== "/") {
					if (script[i] === "\\") i++;
					i++;
				}
				if (i < n) i++;
				continue;
			}
			break;
		}
		if (i >= n) break;
		const cmd = script[i];
		if (cmd === "#") {
			while (i < n && script[i] !== "\n") i++;
			continue;
		}
		if (cmd === "e" || cmd === "w" || cmd === "W") return true;
		if (cmd === "s" || cmd === "y") {
			i++;
			if (i >= n) break;
			const delim = script[i++];
			for (let part = 0; part < 2; part++) {
				while (i < n && script[i] !== delim) {
					if (script[i] === "\\") i++;
					i++;
				}
				if (i < n) i++;
			}
			let flags = "";
			while (i < n && /[a-zA-Z0-9]/.test(script[i])) {
				flags += script[i++];
			}
			if (cmd === "s" && /[ewW]/.test(flags)) return true;
			while (i < n && script[i] !== ";" && script[i] !== "\n" && script[i] !== "}") i++;
			continue;
		}
		// Advance past remaining characters of the current command.
		i++;
		while (i < n && script[i] !== ";" && script[i] !== "\n" && script[i] !== "}") i++;
	}
	return false;
}

function isUnsafeSedArgs(args: string[]): boolean {
	const scripts: string[] = [];
	let explicitExpression = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			if (!explicitExpression && i + 1 < args.length) scripts.push(args[i + 1]);
			break;
		}
		if (arg === "-e" || arg === "--expression") {
			explicitExpression = true;
			if (i + 1 < args.length) scripts.push(args[++i]);
			continue;
		}
		if (arg.startsWith("--expression=")) {
			explicitExpression = true;
			scripts.push(arg.slice("--expression=".length));
			continue;
		}
		if (arg.startsWith("--")) {
			const flag = arg.split("=")[0];
			if (flag === "--in-place" || flag === "--file") return true;
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1) {
			if (/[if]/.test(arg.slice(1))) return true;
			continue;
		}
		if (!explicitExpression && scripts.length === 0) {
			scripts.push(arg);
		}
	}
	return scripts.some(sedScriptWritesOrExecs);
}

const BRANCH_LISTS = /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at)$/;
const BRANCH_WRITE_LONG_FLAGS = new Set([
	"--delete",
	"--move",
	"--copy",
	"--force",
	"--unset-upstream",
	"--set-upstream-to",
	"--edit-description",
	"--track",
	"--no-track",
	"--create-reflog",
]);

function hasUnsafeCommandArgs(words: string[]): boolean {
	const [rawCmd = "", ...args] = words;
	const cmd = rawCmd.toLowerCase();

	if (cmd === "find") {
		return args.some((arg) => FIND_UNSAFE_ACTIONS.test(arg));
	}
	if (cmd === "curl") {
		return isUnsafeCurlArgs(args);
	}
	if (cmd === "awk") {
		return isUnsafeAwkArgs(args);
	}
	if (cmd === "sed") {
		return isUnsafeSedArgs(args);
	}
	if (cmd === "env") {
		// Bare `env` lists environment variables; any operand runs a command.
		return args.some((arg) => !arg.startsWith("-"));
	}
	if (cmd === "sort") {
		return args.some((arg) => /^(-[bdfghiMnRrsVcCmuz]*o|--output(=|$)|--compress-program(=|$))/.test(arg));
	}
	if (cmd === "tree") {
		return args.some((arg) => /^-[a-zA-Z]*o/.test(arg));
	}
	if (cmd === "rg") {
		return args.some((arg) => /^--(pre|hostname-bin)(=|$)/.test(arg));
	}
	if (cmd === "fd") {
		return args.some((arg) => /^(-[HIusigFaLlpq0]*[xX]$|--exec(-batch)?(=|$))/.test(arg));
	}
	if (cmd === "bat") {
		return args.some((arg) => /^--pager(=|$)/.test(arg));
	}
	if (cmd === "uniq") {
		let operands = 0;
		for (let i = 0; i < args.length; i++) {
			if (["-f", "-s", "-w"].includes(args[i])) i++;
			else if (!args[i].startsWith("-")) operands++;
		}
		return operands >= 2;
	}
	if (cmd === "wget") {
		for (let i = 0; i < args.length; i++) {
			const arg = args[i];
			if (arg === "-O" || arg === "--output-document") {
				if (args[i + 1] !== "-") return true;
				i += 1;
				continue;
			}
			if (arg.startsWith("--output-document=")) {
				if (arg.slice("--output-document=".length) !== "-") return true;
				continue;
			}
			if (/^--(post-data|post-file|body-data|body-file|method)(=|$)/.test(arg)) return true;
		}
		return false;
	}
	if (cmd === "git") {
		if (args.some((arg) => /^--output(=|$)/.test(arg))) return true;
		const [subcommand = "", ...rest] = args;
		if (subcommand === "branch") {
			if (
				rest.some((arg) =>
					arg.startsWith("--")
						? BRANCH_WRITE_LONG_FLAGS.has(arg.split("=")[0])
						: arg.startsWith("-") && /[dDmMcCuft]/.test(arg),
				)
			) {
				return true;
			}
			return rest.some((arg) => !arg.startsWith("-")) && !rest.some((arg) => BRANCH_LISTS.test(arg));
		}
		if (subcommand === "remote") {
			const action = rest.find((arg) => !arg.startsWith("-"));
			return action !== undefined && !["show", "get-url"].includes(action);
		}
	}
	return false;
}

function isSafeSegment(segment: string): boolean {
	if (DESTRUCTIVE_PATTERNS.some((p) => p.test(segment))) return false;
	if (writesThroughRedirect(segment)) return false;
	if (!SAFE_PATTERNS.some((p) => p.test(segment))) return false;
	const words = shellWords(segment);
	if (words.length === 0) return false;
	return !hasUnsafeCommandArgs(words);
}

export function isSafeCommand(command: string): boolean {
	if (SUBSTITUTION.test(command) || hasAnsiCNumericEscape(command)) return false;
	const segments = splitSegments(command);
	return segments.length > 0 && segments.every(isSafeSegment);
}

export interface TodoItem {
	step: number;
	text: string;
	completed: boolean;
}

export function cleanStepText(text: string): string {
	let cleaned = text
		.replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1") // Remove bold/italic
		.replace(/`([^`]+)`/g, "$1") // Remove code
		.replace(
			/^(Use|Run|Execute|Create|Write|Read|Check|Verify|Update|Modify|Add|Remove|Delete|Install)\s+(the\s+)?/i,
			"",
		)
		.replace(/\s+/g, " ")
		.trim();

	if (cleaned.length > 0) {
		cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}
	// Keep full text: the exec message and widget display need the whole step.
	// The widget truncates for display (see updateStatus in index.ts).
	return cleaned;
}

export function extractTodoItems(message: string): TodoItem[] {
	const items: TodoItem[] = [];
	// Take the LAST "Plan:" section: since getTextContent includes thinking blocks,
	// a draft in the reasoning block can precede the user-visible plan in the text
	// block — the text block comes last in content order.
	const headers = [...message.matchAll(/\*{0,2}Plan:\*{0,2}\s*\n/gi)];
	if (headers.length === 0) return items;
	const lastHeader = headers[headers.length - 1];
	const planSection = message.slice((lastHeader.index ?? 0) + lastHeader[0].length);
	// Full-line capture: step titles may contain bold/italic/backticks ("1. **Step** \`x\` …").
	// cleanStepText strips the markdown; / and - items are still skipped below.
	const numberedPattern = /^\s*(\d+)[.)]\s+(.+)$/gm;

	for (const match of planSection.matchAll(numberedPattern)) {
		const text = match[2]
			.trim()
			.replace(/\*{1,2}$/, "")
			.trim();
		if (text.length > 5 && !text.startsWith("/") && !text.startsWith("-")) {
			const cleaned = cleanStepText(text);
			if (cleaned.length > 3) {
				items.push({ step: items.length + 1, text: cleaned, completed: false });
			}
		}
	}
	return items;
}

export function extractDoneSteps(message: string): number[] {
	const steps: number[] = [];
	// Canonical and bracket variants: [DONE:1], [DONE: 1], [DONE 1], [Done:1]
	for (const match of message.matchAll(/\[DONE\s*:?\s*(\d+)\]/gi)) {
		steps.push(Number(match[1]));
	}
	// "Done: 1" without brackets
	for (const match of message.matchAll(/\bDone\s*:\s*(\d+)\b/gi)) {
		steps.push(Number(match[1]));
	}
	// "Step 1 done", "Step 2 is complete", "Step 3 finished" — adjacency-anchored,
	// so "Step 9 is not done" / "Step 9 incomplete" never match.
	for (const match of message.matchAll(/\bStep\s*(\d+)\s+(?:is\s+)?(?:done|complete|completed|finished)\b/gi)) {
		steps.push(Number(match[1]));
	}
	return [...new Set(steps)];
}

export function markCompletedSteps(text: string, items: TodoItem[]): number {
	const doneSteps = extractDoneSteps(text);
	let marked = 0;
	for (const step of doneSteps) {
		const item = items.find((t) => t.step === step && !t.completed);
		if (item) {
			item.completed = true;
			marked++;
		}
	}
	return marked;
}

// Whole-plan completion phrasing, used as a fallback when the model summarizes
// without [DONE:n] tags. Only consulted on the run's final message (agent_end).
export function allStepsComplete(message: string): boolean {
	return (
		/(?:all|every)\s+steps?\s+(?:are|is\s+)?(?:done|complete|completed|finished)/i.test(message) ||
		/\b(?:the\s+)?plan\s+(?:is\s+)?(?:complete|completed|done)\b/i.test(message)
	);
}
