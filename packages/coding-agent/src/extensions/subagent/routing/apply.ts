/**
 * Applies the saved routing policy to one spawn (docs/subagent-routing-2026-11-13.md, AC5-AC7): the routed
 * model and effort replace the agent's pin, a spawn's `tools`/`skills` only narrow the agent's own, the child
 * runs without the skill catalog, and the child's env carries the parent ceiling and its `agents:` allowlist.
 * With no policy the agent is returned untouched. A spawn is never refused for a policy problem.
 */

import { applyToolCeiling, ceilingEnv, toolCeiling } from "../../../core/subagent/ceiling.ts";
import { childSurfaces, surfacesEnv } from "../../../core/subagent/surfaces.ts";
import { errorMessage } from "../../_shared/util/values.ts";
import { maxSubagentDepth, subagentDepth } from "../nesting/index.ts";
import type { AgentConfig } from "../registry/agents.ts";
import {
	ALLOWED_AGENTS_ENV,
	childAllowedAgents,
	enforceToolMonotonicity,
	narrowList,
	narrowSkills,
} from "./capabilities.ts";
import { loadPolicy, policyFile } from "./policy.ts";
import { type CatalogModel, routeSpawn } from "./route.ts";

export const PARENT_MODEL_ENV = "NYCODE_SUBAGENT_PARENT_MODEL";
export const PARENT_EFFORT_ENV = "NYCODE_SUBAGENT_PARENT_EFFORT";
/** Read by skills.ts: a child with this set receives no skill paths from resources_discover. */
export const NO_SKILLS_ENV = "NYCODE_SUBAGENT_NO_SKILLS";

type Env = Record<string, string | undefined>;

/** What the orchestrator may ask for, per spawn. */
export interface SpawnRequest {
	model?: string;
	effort?: string;
	tools?: string[];
	skills?: string[];
}

export interface RoutingSession {
	catalog: CatalogModel[];
	/** The session's own model key and thinking level (the parent of a depth-1 spawn). */
	model?: string;
	effort?: string;
	/** The cwd when the project is trusted: its own policy file, if any, replaces the global one. */
	trustedCwd?: string;
	/** experimental.subagentV2: tool ceiling and edit surfaces carried down the tree. */
	treeLimits?: boolean;
}

export interface ResolvedSpawn {
	agent: AgentConfig;
	env: Record<string, string>;
	args: string[];
	/** `route: ...` line for the result text; absent when nothing was routed. */
	note?: string;
}

let session: RoutingSession = { catalog: [] };
export function setRoutingSession(next: RoutingSession): void {
	session = next;
}

export function routingNote(
	route: { model: string; effort: string; source: string; reason: string },
	ignored: string[],
): string {
	return `route: ${route.model} · ${route.effort} (${route.source}: ${route.reason}${ignored.length ? `; ignored ${ignored.join("; ")}` : ""})`;
}

export function resolveSpawn(
	agent: AgentConfig,
	request: SpawnRequest | undefined,
	brief: string,
	env: Env = process.env,
): ResolvedSpawn {
	return withTreeLimits(routedSpawn(agent, request, brief, env), brief, env);
}

/** experimental.subagentV2 (audit finding 15): the child gets at most its parent's tools and carries its own list
 * down as the ceiling of its children; a brief's edit surfaces confine it. An env ceiling binds even with the flag
 * off here: the parent that set it decided. */
function withTreeLimits(resolved: ResolvedSpawn, brief: string, env: Env): ResolvedSpawn {
	const ceiling = toolCeiling(env);
	if (!session.treeLimits && ceiling === undefined) return resolved;
	const tools = applyToolCeiling(resolved.agent.tools, ceiling);
	return {
		...resolved,
		agent: tools ? { ...resolved.agent, tools } : resolved.agent,
		env: { ...resolved.env, ...ceilingEnv(tools), ...surfacesEnv(childSurfaces(brief, env)) },
	};
}

function routedSpawn(agent: AgentConfig, request: SpawnRequest | undefined, brief: string, env: Env): ResolvedSpawn {
	const monoBase = enforceToolMonotonicity(agent, env);
	const baseEnv: Record<string, string> = {
		...monoBase.env,
		[ALLOWED_AGENTS_ENV]: childAllowedAgents(monoBase.agent, env),
	};
	if (baseEnv[ALLOWED_AGENTS_ENV] === "") delete baseEnv[ALLOWED_AGENTS_ENV];
	const base: ResolvedSpawn = { agent: monoBase.agent, env: baseEnv, args: [] };
	try {
		const file = policyFile(env, session.trustedCwd);
		const policy = loadPolicy(file);
		if (!policy) return base;
		const degree = subagentDepth(env) + 1;
		const parentModel = env[PARENT_MODEL_ENV] ?? session.model;
		const parentEffort = env[PARENT_EFFORT_ENV] ?? session.effort;
		const agentPin = monoBase.agent.model ?? monoBase.agent.modelAlias;
		const route = routeSpawn({
			policy,
			catalog: session.catalog,
			parent: {
				...(parentModel !== undefined ? { model: parentModel } : {}),
				...(parentEffort !== undefined ? { effort: parentEffort } : {}),
			},
			degree,
			agent: {
				name: monoBase.agent.name,
				...(monoBase.agent.tools !== undefined ? { tools: monoBase.agent.tools } : {}),
				...(agentPin !== undefined ? { pin: agentPin } : {}),
			},
			brief,
			...(request !== undefined ? { request } : {}),
		});
		const tools = narrowList(monoBase.agent.tools, request?.tools);
		const skills = narrowSkills(monoBase.agent.skills, request?.skills);
		const atCeiling = degree >= maxSubagentDepth(env);
		const { modelAlias: _droppedAlias, ...agentWithoutAlias } = monoBase.agent;
		const narrowedAgent: AgentConfig = {
			...(route ? agentWithoutAlias : monoBase.agent),
			...(route ? { model: route.model, effort: route.effort } : {}),
			...(tools.value ? { tools: tools.value } : {}),
			...(skills.value ? { skills: skills.value } : {}),
			...(atCeiling ? { disallowedTools: [...(monoBase.agent.disallowedTools ?? []), "subagent"] } : {}),
		};
		const monoFinal = enforceToolMonotonicity(narrowedAgent, env);
		const ignored = [
			...(tools.ignored.length ? [`tools ${tools.ignored.join(",")}`] : []),
			...(skills.ignored.length ? [`skills ${skills.ignored.join(",")}`] : []),
		];
		return {
			agent: monoFinal.agent,
			env: {
				...base.env,
				...monoFinal.env,
				// The child reads the parent's file even from another cwd, so a nested spawn keeps the project policy.
				NYCODE_SUBAGENT_ROUTING_FILE: file,
				...(route ? { [PARENT_MODEL_ENV]: route.model, [PARENT_EFFORT_ENV]: route.effort } : {}),
				[NO_SKILLS_ENV]: "1",
			},
			args: ["--no-skills"],
			note: route
				? routingNote(route, ignored)
				: `route: no allowed model available, agent pin kept${ignored.length ? `; ignored ${ignored.join("; ")}` : ""}`,
		};
	} catch (error) {
		return { ...base, note: `route: skipped (${errorMessage(error)})` };
	}
}
