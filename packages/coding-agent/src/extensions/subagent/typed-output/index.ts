// Per-call `isolated` and `outputSchema` for subagent runs (audit finding 15, NYCODE_SUBAGENT_TYPED=1).

import { type JsonObject, type Tool, validateToolArguments } from "@nycode/ai";
import { errorMessage } from "../../_shared/util/values.ts";
import type { SingleResult } from "../core/types.ts";
import type { AgentConfig } from "../registry/agents.ts";
import { getFinalOutput } from "../render/render.ts";

/** True when the tool schema offers `isolated` and `outputSchema`. */
export function typedSubagentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.NYCODE_SUBAGENT_TYPED === "1";
}

/** The agent list with `agentName` running in its own git worktree, as `isolation: worktree` would. */
export function withIsolation(agents: AgentConfig[], agentName: string): AgentConfig[] {
	return agents.map((agent) => (agent.name === agentName ? { ...agent, isolation: "worktree" } : agent));
}

/** The task with the output contract the child must follow. */
export function withOutputContract(task: string, schema: Record<string, unknown>): string {
	return `${task}\n\nEnd your final answer with one JSON value that matches this JSON Schema, in a \`\`\`json block, and nothing after it:\n\`\`\`json\n${JSON.stringify(schema)}\n\`\`\``;
}

/** A final answer checked against an output schema: the bare JSON, or why it does not match. */
export type TypedText = { kind: "valid"; text: string } | { kind: "invalid"; reason: string };

/** Check a final answer against `schema`; a valid answer becomes the bare, formatted JSON. */
export function checkTypedText(output: string, schema: Record<string, unknown>): TypedText {
	const parsed = extractJson(output);
	if (parsed.kind === "none") return { kind: "invalid", reason: "the final answer has no JSON value" };
	const tool: Tool = { name: "outputSchema", description: "", parameters: schema as Tool["parameters"] };
	try {
		const value: unknown = validateToolArguments(tool, {
			type: "toolCall",
			id: "output",
			name: "outputSchema",
			// The schema check below is what makes this a valid argument object.
			arguments: parsed.value as JsonObject,
		});
		return { kind: "valid", text: JSON.stringify(value, null, 2) };
	} catch (error) {
		return { kind: "invalid", reason: errorMessage(error) };
	}
}

/**
 * Check a foreground run's final answer. A valid answer replaces the last assistant text with the
 * bare JSON (the parent parses it directly); a missing or invalid one fails the run with the reason.
 */
export function checkTypedOutput(result: SingleResult, schema: Record<string, unknown>): SingleResult {
	const checked = checkTypedText(getFinalOutput(result.messages), schema);
	if (checked.kind === "invalid") {
		return {
			...result,
			exitCode: 1,
			stderr: `${result.stderr ? `${result.stderr}\n` : ""}outputSchema: ${checked.reason}`,
		};
	}
	const messages = [...result.messages];
	const last = messages.findLastIndex((m) => m.role === "assistant");
	const prev = last >= 0 ? messages[last] : undefined;
	if (prev && prev.role === "assistant") {
		messages[last] = {
			...prev,
			content: [{ type: "text", text: checked.text }],
		};
	}
	return { ...result, messages };
}

type Extracted = { kind: "none" } | { kind: "json"; value: unknown };

/** The last ```json block, else the whole answer when it is JSON. */
function extractJson(output: string): Extracted {
	const blocks = [...output.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
	const candidates: string[] = [];
	for (let i = blocks.length - 1; i >= 0; i--) {
		const body = blocks[i]?.[1];
		if (body !== undefined) candidates.push(body);
	}
	candidates.push(output);
	for (const candidate of candidates) {
		try {
			return { kind: "json", value: JSON.parse(candidate.trim()) };
		} catch {
			// try the next candidate
		}
	}
	return { kind: "none" };
}
