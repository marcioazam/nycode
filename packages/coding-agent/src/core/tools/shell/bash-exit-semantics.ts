/**
 * Exit code 1 of a query command that answers "no" rather than failing (ZCode audit finding 24,
 * `NYCODE_BASH_SEMANTIC_EXIT=1`): grep and rg found no match, diff found differences, test found the condition false.
 * Only a command line whose exit code is that command's own qualifies: one simple command, or the last command of a
 * plain pipeline. Anything with `;`, `&&`, `||`, `&`, a newline, a subshell, a group, a substitution or a file
 * redirection keeps exit 1 as an error, since another command, or the shell failing to open a file, may have set it.
 */

/**
 * What exit code 1 of `command` means when its final command is a query, or undefined when it is an error.
 * `allowPipeline` is false when something outside the command can change how a pipeline's status is computed,
 * such as a command prefix that may set `pipefail`.
 */
export function exitOneMeaning(command: string, allowPipeline: boolean): string | undefined {
	const segments = splitPlainPipeline(command.trim());
	if (!segments || (segments.length > 1 && !allowPipeline)) return undefined;
	const lastSegment = segments.at(-1);
	if (lastSegment === undefined) return undefined;
	const words = lastSegment.trim().split(/\s+/);
	// Leading assignments (`LC_ALL=C grep ...`) do not change which command runs.
	for (let word = words[0]; word !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word); word = words[0])
		words.shift();
	const name = (words[0] ?? "").split("/").pop();
	switch (name) {
		case "grep":
		case "egrep":
		case "fgrep":
		case "rg":
			return `${name}: no matches found`;
		case "diff":
			return "diff: files differ";
		case "test":
		case "[":
			return `${name}: condition is false`;
		case "git":
			return gitExitOneMeaning(words.slice(1));
		default:
			return undefined;
	}
}

/** `git grep` and `git diff` after git's own leading options (`--no-pager`, `-C <dir>`, `-c <name=value>`). */
function gitExitOneMeaning(args: string[]): string | undefined {
	let index = 0;
	while (index < args.length) {
		if (args[index] === "-C" || args[index] === "-c") index += 2;
		else if (args[index] === "--no-pager") index += 1;
		else break;
	}
	if (args[index] === "grep") return "git grep: no matches found";
	if (args[index] === "diff") return "git diff: files differ";
	return undefined;
}

/**
 * The commands of `command` split at unquoted `|`, or undefined when it holds anything but one simple command or a
 * plain pipeline. Quotes are honored so a `;` or `|` inside a pattern does not count. The only redirections allowed
 * are to a file descriptor (`2>&1`) and to or from `/dev/null`, which cannot fail.
 */
function splitPlainPipeline(command: string): string[] | undefined {
	if (command.length === 0) return undefined;
	const segments: string[] = [];
	let start = 0;
	let quote: "'" | '"' | undefined;
	for (let index = 0; index < command.length; index++) {
		const char = command[index];
		if (quote) {
			if (char === quote) quote = undefined;
			else if (char === "\\" && quote === '"') index++;
			else if (quote === '"' && (char === "`" || (char === "$" && command[index + 1] === "("))) return undefined;
			continue;
		}
		switch (char) {
			case "'":
			case '"':
				quote = char;
				break;
			case "\\":
				index++;
				break;
			case "|":
				if (command[index + 1] === "|" || command[index + 1] === "&") return undefined;
				segments.push(command.slice(start, index));
				start = index + 1;
				break;
			case ">":
			case "<": {
				const target = command
					.slice(index + 1)
					.replace(/^>/, "")
					.trimStart();
				if (!target.startsWith("&") && !/^\/dev\/null(\s|$)/.test(target)) return undefined;
				break;
			}
			case "&":
				if (command[index - 1] !== ">" && command[index - 1] !== "<") return undefined;
				break;
			case "$":
				if (command[index + 1] === "(") return undefined;
				break;
			case ";":
			case "\n":
			case "`":
			case "(":
			case ")":
			case "{":
			case "}":
				return undefined;
		}
	}
	if (quote) return undefined;
	segments.push(command.slice(start));
	return segments.every((segment) => segment.trim().length > 0) ? segments : undefined;
}
