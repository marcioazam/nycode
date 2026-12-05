// The environment a child CLI or MCP server inherits (audit finding 20): without the parent session's markers, without
// the variables that point it at the parent's storage (so it cannot write into Nycode's or Claude's state), and without
// credential-looking variables. What the child's own config passes explicitly is added back by the caller.
import { withoutSecretEnv } from "../../process/shell.ts";

// Markers of the running session: a child that saw them would act as a subagent, under the parent's permission mode,
// or with its bypass.
const SESSION_MARKER =
	/^(?:NYCODE_SUBAGENT|NYCODE_PERMISSION_MODE$|NYCODE_BYPASS_|NYCODE_PLAN_|NYCODE_PARENT_|NYCODE_MAX_BUDGET_USD$)/;
// Storage overrides: with them a child would read or write the parent's sessions, auth and settings.
const STORAGE_OVERRIDE = /^(?:NYCODE_CODING_AGENT_DIR|NYCODE_SESSION_DIR|CLAUDE_CONFIG_DIR|PI_CODING_AGENT_DIR)$/;

/** `env` for a child process: session markers, storage overrides and credential-looking variables removed. */
export function sanitizeCliChildEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	const kept: Record<string, string> = {};
	for (const [name, value] of Object.entries(withoutSecretEnv(env))) {
		if (value === undefined || SESSION_MARKER.test(name) || STORAGE_OVERRIDE.test(name)) continue;
		kept[name] = value;
	}
	return kept;
}

/** Whether MCP stdio servers get the sanitized environment (NYCODE_MCP_ENV_FILTER=1; off: many servers read tokens). */
export const mcpEnvFilterEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.NYCODE_MCP_ENV_FILTER === "1";
