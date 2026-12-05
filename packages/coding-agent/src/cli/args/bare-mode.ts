/**
 * Shared helper for `--bare` mode (`NYCODE_BARE=1`).
 *
 * Bare mode suppresses user/project auto-discovery (skills, templates, themes,
 * context files, auto-memory, non-managed hooks, user/project MCP servers, and
 * stored `auth.json` credentials) while ALWAYS preserving managed policies
 * (`managed-settings.json`, `managed-mcp.json`) and permission gates.
 */
export function isBareMode(env: NodeJS.ProcessEnv = process.env): boolean {
	const value = (env.NYCODE_BARE ?? "").trim().toLowerCase();
	return value === "1" || value === "true" || value === "yes";
}
