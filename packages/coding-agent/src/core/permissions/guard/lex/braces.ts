// Bash brace expansion (`{a,b}`): the shell turns `{ls,-l,/}` into the three words `ls -l /`, so the guard must too.
// Only comma lists are expanded (`{1..3}` ranges build no command or flag the guard reads). Quotes, backslashes and
// `${...}` keep their braces; a word is cut at unquoted whitespace and operators, as the tokenizer will cut it.

/** Words an expansion may build before the text is left as written (`{a,b}{a,b}...` grows exponentially). */
const MAX_WORDS = 4096;
const WORD_BREAK = " \t\r\n;|&()<>";

/** For each character: true when it is neither quoted nor escaped. */
function plainMask(text: string): boolean[] {
	const mask: boolean[] = [];
	let quote = "";
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (quote === "'") {
			mask.push(false);
			if (c === "'") quote = "";
		} else if (c === "\\") {
			mask.push(false);
			if (i + 1 < text.length) mask.push(false);
			i++;
		} else if (quote === '"') {
			mask.push(false);
			if (c === '"') quote = "";
		} else if (c === "'" || c === '"') {
			mask.push(false);
			quote = c;
		} else {
			mask.push(true);
		}
	}
	return mask;
}

interface BraceGroup {
	open: number;
	close: number;
	items: string[];
}

/** The first `{item,item,...}` of one word: balanced, with at least one comma at its own level, not `${`. */
function braceGroup(word: string): BraceGroup | undefined {
	const mask = plainMask(word);
	for (let open = 0; open < word.length; open++) {
		if (word.charAt(open) !== "{" || mask[open] !== true || word.charAt(open - 1) === "$") continue;
		let depth = 0;
		const cuts = [open];
		for (let i = open; i < word.length; i++) {
			if (mask[i] !== true) continue;
			const c = word.charAt(i);
			if (c === "{") depth++;
			else if (c === ",") {
				if (depth === 1) cuts.push(i);
			} else if (c === "}" && --depth === 0) {
				if (cuts.length === 1) break;
				cuts.push(i);
				const items = cuts.slice(1).map((end, n) => word.slice((cuts[n] ?? open) + 1, end));
				return { open, close: i, items };
			}
		}
	}
	return undefined;
}

function expandWord(word: string, budget: { left: number }): string[] {
	const group = braceGroup(word);
	if (group === undefined) {
		budget.left--;
		return [word];
	}
	const out: string[] = [];
	for (const item of group.items) {
		if (budget.left <= 0) break;
		out.push(...expandWord(word.slice(0, group.open) + item + word.slice(group.close + 1), budget));
	}
	return out;
}

/** The command line with every unquoted comma brace list written out as separate words. */
export function expandBraces(text: string): string {
	if (!text.includes("{")) return text;
	const mask = plainMask(text);
	let out = "";
	let start = 0;
	for (let i = 0; i <= text.length; i++) {
		if (i < text.length && !(mask[i] === true && WORD_BREAK.includes(text.charAt(i)))) continue;
		const word = text.slice(start, i);
		const budget = { left: MAX_WORDS };
		const words = word.includes("{") ? expandWord(word, budget) : [word];
		out += (budget.left > 0 ? words : [word]).join(" ") + text.charAt(i);
		start = i + 1;
	}
	return out;
}
