/**
 * Optional static check of a codemode script before it starts (`NYCODE_CODEMODE_PRECHECK=1`, ZCode audit finding 14):
 * a `tools.<name>` read of a tool that is not callable fails the script before any nested call runs. Without it, the
 * sandbox's `tools` proxy throws only when that line runs, after the calls before it already had their effects.
 * Syntax errors need no check here: QuickJS compiles the whole script before running any of it.
 */

import { toCodemodeIdentifier } from "@nycode/codemode";

/** Whether the precheck is on: behind a flag until an eval shows it does not reject valid scripts. */
export const codemodePrecheckEnabled = (): boolean => process.env.NYCODE_CODEMODE_PRECHECK === "1";

// `tools.x` or `tools?.x`, not `obj.tools.x` or `mytools.x`.
const TOOL_READ = /(?<![\w$.])tools\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g;
// A script that binds its own `tools` (a parameter, a variable, a destructured name) is not checked.
const TOOLS_BINDING = /\b(?:var|let|const|function|class)\s+tools\b|[(,{]\s*tools\s*[,)}=:]|\btools\s*=>/;

/**
 * The error for the first `tools.<name>` read that names no callable tool, or undefined when every read is known.
 * Strings, template text and comments are skipped; reads the sandbox's proxy lets through (`then`, `toJSON`, members
 * of `Object.prototype`) are allowed.
 */
export function precheckToolReads(code: string, toolNames: readonly string[]): string | undefined {
	const source = blankLiterals(code);
	if (TOOLS_BINDING.test(source)) return undefined;
	const known = new Set(toolNames.flatMap((name) => [name, toCodemodeIdentifier(name)]));
	for (const match of source.matchAll(TOOL_READ)) {
		const name = match[1];
		if (!name || known.has(name) || name === "then" || name === "toJSON" || Object.hasOwn(Object.prototype, name)) {
			continue;
		}
		const line = source.slice(0, match.index).split("\n").length;
		const listed = toolNames.map(toCodemodeIdentifier);
		const wanted = comparable(name);
		const close = listed.filter(
			(tool) => wanted && (comparable(tool).includes(wanted) || wanted.includes(comparable(tool))),
		);
		const hint =
			close.length > 0
				? ` Did you mean ${close
						.slice(0, 5)
						.map((tool) => `tools.${tool}`)
						.join(", ")}?`
				: listed.length > 0 && listed.length <= 20
					? ` Available: ${listed.join(", ")}.`
					: "";
		return `tools.${name} (line ${line}) does not exist.${hint} ALL_TOOLS lists every tool; searchTools(query) finds tools by topic.`;
	}
	return undefined;
}

const comparable = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * `code` with the text of comments, strings and template literals replaced by spaces (newlines kept), so only code is
 * matched. `${ }` expressions inside templates stay code. Regular expression literals are not recognized; a `tools.x`
 * inside one is read as code, which only matters for a name that is not a tool.
 */
export function blankLiterals(code: string): string {
	const out: string[] = [];
	// One entry per open template: the brace depth of its current `${ }` expression, or -1 while in its text.
	const templates: number[] = [];
	let i = 0;
	const blank = (from: number, to: number) => {
		for (let k = from; k < to; k++) out.push(code[k] === "\n" ? "\n" : " ");
	};
	while (i < code.length) {
		const c = code[i];
		if (c === undefined) break;
		const inText = templates.at(-1) === -1;
		if (inText) {
			const start = i;
			while (i < code.length && code[i] !== "`" && !(code[i] === "$" && code[i + 1] === "{"))
				i += code[i] === "\\" ? 2 : 1;
			blank(start, Math.min(i, code.length));
			if (i >= code.length) break;
			if (code[i] === "`") templates.pop();
			else {
				templates[templates.length - 1] = 0;
				out.push(" ");
				i++;
			}
			out.push(" ");
			i++;
			continue;
		}
		if (c === "/" && code[i + 1] === "/") {
			const end = code.indexOf("\n", i);
			const stop = end === -1 ? code.length : end;
			blank(i, stop);
			i = stop;
		} else if (c === "/" && code[i + 1] === "*") {
			const end = code.indexOf("*/", i + 2);
			const stop = end === -1 ? code.length : end + 2;
			blank(i, stop);
			i = stop;
		} else if (c === "'" || c === '"') {
			let k = i + 1;
			while (k < code.length && code[k] !== c && code[k] !== "\n") k += code[k] === "\\" ? 2 : 1;
			const stop = Math.min(k + 1, code.length);
			blank(i, stop);
			i = stop;
		} else if (c === "`") {
			templates.push(-1);
			out.push(" ");
			i++;
		} else {
			const depth = templates.at(-1);
			if (depth !== undefined) {
				if (c === "{") templates[templates.length - 1] = depth + 1;
				else if (c === "}" && depth === 0) {
					templates[templates.length - 1] = -1;
					out.push(" ");
					i++;
					continue;
				} else if (c === "}") templates[templates.length - 1] = depth - 1;
			}
			out.push(c);
			i++;
		}
	}
	return out.join("");
}
