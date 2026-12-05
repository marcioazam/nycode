// Claude tool spellings (`Bash`, `MultiEdit`) -> registered Nycode tools, for AgentLoopConfig.toolNameAliases.
import { claudeToolAliases, claudeToolName } from "../permissions/rules/claude-tool-names.ts";

/**
 * The alias map for the registered tools: every spelling of a tool another harness uses, in the exact case the model
 * would write it plus its lowercase form. Only registered targets get entries, and a registered name is never an alias.
 */
export function buildToolNameAliases(registered: Iterable<string>): ReadonlyMap<string, string> {
	const names = new Set(registered);
	const aliases = new Map<string, string>();
	for (const name of names) {
		const claude = claudeToolName(name);
		for (const spelling of [...(claude === undefined ? [] : [claude]), ...claudeToolAliases(name)]) {
			for (const key of [spelling, spelling.toLowerCase()]) {
				if (key !== name && !names.has(key)) aliases.set(key, name);
			}
		}
	}
	return aliases;
}
