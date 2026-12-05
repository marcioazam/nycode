// `cmd /c <payload>` from PowerShell: PowerShell hands the payload to cmd.exe untouched, so its delete and disk
// commands (`rd /s /q`, `del /s /q`, `format`, `diskpart`, `shutdown`) need their own reading.
import type { Finding } from "../lex/tokens.ts";
import { catastrophicPsTarget } from "./paths.ts";
import { cmdletName, stripQuotes, words } from "./syntax.ts";

const SEGMENT_SPLIT_RE = /&&|\|\||[&|]/;
/** `/s`, `/q` or the packed `/s/q`: cmd switches are single letters, so `/home` is a path. */
const SWITCHES_RE = /^(?:\/[a-z])+$/i;
const RMDIR_CMDS = words("rd rmdir del erase");
const DISK_CMDS = words("format diskpart");
const POWER_SWITCHES = ["s", "r", "p", "h", "g", "l"];

/** Findings of one cmd.exe command line (the payload of `/c`), split at `&`, `&&`, `|` and `||`. */
export function checkCmdPayload(payload: string): Finding[] {
	const found: Finding[] = [];
	for (const segment of payload.split(SEGMENT_SPLIT_RE)) {
		const [head, ...rest] = segment
			.trim()
			.split(/\s+/)
			.map(stripQuotes)
			.filter((token) => token !== "");
		if (head === undefined) continue;
		const name = cmdletName(head);
		const flags = new Set<string>();
		const targets: string[] = [];
		for (const token of rest) {
			if (SWITCHES_RE.test(token)) {
				for (const flag of token.matchAll(/\/([a-z])/gi)) flags.add((flag[1] ?? "").toLowerCase());
			} else targets.push(token);
		}
		if (RMDIR_CMDS.has(name) && flags.has("s")) {
			if (targets.some(catastrophicPsTarget))
				found.push(["deny", `cmd ${name} /s em diretório raiz, home ou sistema`]);
			if (flags.has("q") || flags.has("f")) found.push(["deny", `cmd ${name} /s forçado`]);
			else found.push(["ask", `cmd ${name} /s recursivo`]);
		} else if (DISK_CMDS.has(name) || (name === "shutdown" && POWER_SWITCHES.some((flag) => flags.has(flag)))) {
			found.push(["deny", `cmd destrutivo: ${head}`]);
		}
	}
	return found;
}
