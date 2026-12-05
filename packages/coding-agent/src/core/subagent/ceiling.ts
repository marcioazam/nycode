// The tool ceiling of a subagent tree (experimental.subagentV2): a child runs with at most the tools its parent's
// ceiling allows, and passes its own effective list down as the ceiling of its children. The intersection only ever
// narrows, so a read-only child cannot spawn a grandchild that writes. The main session has no ceiling.

export const TOOL_CEILING_ENV = "NYCODE_SUBAGENT_TOOL_CEILING";

/** The ceiling this process runs under, or undefined (no ceiling). */
export function toolCeiling(env: Record<string, string | undefined> = process.env): string[] | undefined {
	const raw = env[TOOL_CEILING_ENV];
	if (raw === undefined) return undefined;
	return raw.split(",").filter(Boolean);
}

/** The tools a child gets: its own list cut to the ceiling; an agent with no list gets the ceiling itself. */
export function applyToolCeiling(
	tools: readonly string[] | undefined,
	ceiling: readonly string[] | undefined,
): string[] | undefined {
	if (ceiling === undefined) return tools ? [...tools] : undefined;
	if (tools === undefined) return [...ceiling];
	const allowed = new Set(ceiling);
	return tools.filter((tool) => allowed.has(tool));
}

/** The env entry that makes `tools` the ceiling of the child's own children (none for an unrestricted child). */
export function ceilingEnv(tools: readonly string[] | undefined): Record<string, string> {
	return tools === undefined ? {} : { [TOOL_CEILING_ENV]: tools.join(",") };
}
