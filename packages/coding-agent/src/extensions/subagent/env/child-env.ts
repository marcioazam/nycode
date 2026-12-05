// Env a subagent child receives from its agent definition and the experimental flags: per-agent permissions,
// the max-turns summary step and the parent's cache affinity key.
import type { ExtensionAPI } from "../../../core/extensions/types.ts";
import { AGENT_PERMISSIONS_ENV, chainAgentPermissions } from "../../../core/permissions/rules/agent-layer.ts";
import { type ExperimentalFeature, experimentalEnabled } from "../../../core/settings/settings-nycode.ts";
import { MAX_TURNS_ENV, MAX_TURNS_SUMMARY_ENV } from "../../../core/subagent/max-turns-summary.ts";
import type { AgentConfig } from "../registry/agents.ts";

/** Routing key the child sends to its provider instead of its own session id (experimental.subagentCacheAffinity). */
export const CACHE_AFFINITY_ENV = "NYCODE_CACHE_AFFINITY_KEY";

interface ChildEnvSource {
	flag(feature: ExperimentalFeature): boolean;
	sessionId(): string;
}

// The spawn sites sit far from the extension API, so the current session registers its settings and id here
// at session_start. Unset (hook runners, tests) means every flag is off.
let source: ChildEnvSource | undefined;

/** Registers where the flags and the session id come from; called at every session_start. */
export function configureChildEnv(nycode: ExtensionAPI, sessionManager: { getSessionId(): string }): void {
	source = {
		flag: (feature) => {
			// shortcut: settings are unreadable while the extension loads or after a /reload (stale api): off.
			try {
				return experimentalEnabled(nycode.getSettings(), process.env, feature);
			} catch {
				return false;
			}
		},
		sessionId: () => sessionManager.getSessionId(),
	};
}

/** Whether this agent's child gets the summary turn: the global flag or the agent's own frontmatter. */
function summarizesOnMaxTurns(agent: AgentConfig): boolean {
	return (
		agent.maxTurns !== undefined && (agent.summarizeOnMaxTurns === true || !!source?.flag("subagentMaxTurnsSummary"))
	);
}

/** Assistant turns after which the parent ends the child: maxTurns, plus the summary turn when it is on. */
export function turnKillLimit(agent: AgentConfig): number | undefined {
	if (agent.maxTurns === undefined) return undefined;
	return summarizesOnMaxTurns(agent) ? agent.maxTurns + 1 : agent.maxTurns;
}

const TRACEPARENT_LOOKUP = Symbol.for("nycode:diag-traceparent");

/** TRACEPARENT of the `subagent` tool span in flight, so the child's spans nest under it (G2): the diagnostics
 * extension publishes a per-toolCallId lookup; absent (diagnostics off, unknown id) the child keeps what it inherits. */
export function traceparentEnv(toolCallId: string | undefined): Record<string, string> {
	if (!toolCallId) return {};
	try {
		const lookup = (globalThis as Record<symbol, unknown>)[TRACEPARENT_LOOKUP];
		if (typeof lookup !== "function") return {};
		const tp = (lookup as (id: string) => unknown)(toolCallId);
		return typeof tp === "string" && tp !== "" ? { TRACEPARENT: tp } : {};
	} catch {
		return {};
	}
}

/** Child env for one agent run; empty when the agent and the flags ask for nothing. */
export function childRunEnv(agent: AgentConfig): Record<string, string> {
	const env: Record<string, string> = {};
	if (agent.permissions)
		env[AGENT_PERMISSIONS_ENV] = chainAgentPermissions(process.env[AGENT_PERMISSIONS_ENV], agent.permissions);
	if (agent.maxTurns !== undefined && summarizesOnMaxTurns(agent)) {
		env[MAX_TURNS_ENV] = String(agent.maxTurns);
		env[MAX_TURNS_SUMMARY_ENV] = "1";
	} else if (process.env[MAX_TURNS_SUMMARY_ENV] !== undefined) {
		// This process is itself a summarizing child: its own cap must not leak into a grandchild.
		env[MAX_TURNS_ENV] = "";
		env[MAX_TURNS_SUMMARY_ENV] = "";
	}
	if (source?.flag("subagentCacheAffinity")) {
		// A child of a child keeps the root's key, so the whole tree shares one routing key.
		env[CACHE_AFFINITY_ENV] = process.env[CACHE_AFFINITY_ENV] || source.sessionId();
	}
	return env;
}
