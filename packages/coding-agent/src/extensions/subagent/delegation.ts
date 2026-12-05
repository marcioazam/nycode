/**
 * Eval-gated delegation options of the subagent tool (docs/audits/dsh-vs-nycode/backlog.md, class B; each
 * is in the tool schema only while its `experimental.*` setting is on, so it costs no tokens otherwise):
 * - `forkContext` (Finding 10): the child starts from the parent's completed turns, on the parent's model,
 *   so a provider prefix cache already warm from the parent serves the child's first request;
 * - `outputSchema` (Finding 31): the child gets a `structured_output` tool whose parameters are the schema
 *   (the agent loop validates the arguments and returns errors in-turn) and must call it once to finish.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import type { SessionEntry, SessionHeader } from "../../core/session/session-manager.ts";
import { CURRENT_SESSION_VERSION } from "../../core/session/session-manager.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { addPromptSection } from "../_shared/commands/prompt-options.ts";
import type { DelegationFlags, SubagentParamsStatic } from "./core/params.ts";

export const OUTPUT_SCHEMA_ENV = "NYCODE_SUBAGENT_OUTPUT_SCHEMA";
export const OUTPUT_FILE_ENV = "NYCODE_SUBAGENT_OUTPUT_FILE";
export const MAX_OUTPUT_SCHEMA_CHARS = 32 * 1024;
export const STRUCTURED_OUTPUT_TOOL = "structured_output";
export const FORK_MAX_CONTEXT_PERCENT = 60;

/** What one single-mode delegation carries beyond agent and task. */
export interface Delegation {
	/** Parent branch prefix and model for a forked child. */
	fork?: { entries: SessionEntry[]; model?: string };
	outputSchema?: Record<string, unknown>;
}

/**
 * The branch up to the last entry after which no tool call is waiting for its result. The parent's
 * current turn (the assistant message calling the subagent tool) is left out, so the prefix never holds
 * a tool call without its result.
 */
export function completedTurnPrefix(entries: SessionEntry[]): SessionEntry[] {
	const pending = new Set<string>();
	let lastSafe = -1;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		if (!entry) continue;
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "assistant") {
				for (const block of message.content) if (block.type === "toolCall") pending.add(block.id);
			} else if (message.role === "toolResult") {
				pending.delete(message.toolCallId);
			}
		}
		if (pending.size === 0) lastSafe = i;
	}
	// Ending on an assistant message whose tools all returned is fine; ending right after a user message
	// would make the child answer it again, so drop trailing user messages.
	let end = lastSafe;
	while (end >= 0) {
		const entry = entries[end];
		if (entry?.type === "message" && entry.message.role === "user") end--;
		else break;
	}
	return entries.slice(0, end + 1);
}

/** Write a session file the child resumes with `--session-id id --session-dir dir`. */
export function writeForkSession(dir: string, id: string, cwd: string, entries: SessionEntry[]): string {
	const timestamp = new Date().toISOString();
	const header: SessionHeader = { type: "session", version: CURRENT_SESSION_VERSION, id, timestamp, cwd };
	const file = path.join(dir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
	const lines = [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n");
	fs.writeFileSync(file, `${lines}\n`, { mode: 0o600, flag: "wx" });
	return file;
}

/** Replace any model and thinking arguments with the parent's model, so the child shares its prefix. */
export function withForkModel(args: string[], model: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) continue;
		if (arg === "--model" || arg === "--thinking") {
			i++;
			continue;
		}
		out.push(arg);
	}
	return [...out, "--model", model];
}

/** A tools allowlist replaces the child's whole selection, so it has to name the tool the child must call. */
export const withStructuredOutputTool = <T extends { tools?: string[] }>(agent: T): T =>
	agent.tools && agent.tools.length > 0 && !agent.tools.includes(STRUCTURED_OUTPUT_TOOL)
		? { ...agent, tools: [...agent.tools, STRUCTURED_OUTPUT_TOOL] }
		: agent;

/** The schema the child's tool takes: object schemas as given, anything else under a `result` key. */
export function toolSchemaFor(schema: Record<string, unknown>): { schema: Record<string, unknown>; wrapped: boolean } {
	if (schema.type === "object") return { schema, wrapped: false };
	return { schema: { type: "object", properties: { result: schema }, required: ["result"] }, wrapped: true };
}

/** An error text for a schema the child cannot use, or undefined. */
export function outputSchemaError(schema: unknown): string | undefined {
	if (schema === null || typeof schema !== "object" || Array.isArray(schema))
		return "outputSchema must be a JSON Schema object";
	if (JSON.stringify(schema).length > MAX_OUTPUT_SCHEMA_CHARS)
		return `outputSchema is over ${MAX_OUTPUT_SCHEMA_CHARS} characters`;
	return undefined;
}

/** The captured value, or undefined when the child never called structured_output. */
export function readStructuredOutput(file: string): unknown {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

const INSTRUCTION =
	"When the task is done, call the structured_output tool exactly once with your result; its parameters are the required output schema. If a call is rejected, fix the arguments and call it again. After it succeeds, end your turn without calling other tools.";

/** Child side: register structured_output when the parent passed a schema through the environment. */
export function registerStructuredOutput(nycode: ExtensionAPI, env: NodeJS.ProcessEnv = process.env): void {
	const raw = env[OUTPUT_SCHEMA_ENV];
	const file = env[OUTPUT_FILE_ENV];
	if (!raw || !file) return;
	// The contract is between this child and its parent: grandchildren and shell commands inherit
	// process.env and must neither register the tool nor write the parent's output file.
	delete env[OUTPUT_SCHEMA_ENV];
	delete env[OUTPUT_FILE_ENV];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return;
	}
	if (outputSchemaError(parsed)) return;
	const { schema, wrapped } = toolSchemaFor(parsed as Record<string, unknown>);
	let captured = false;
	nycode.registerTool({
		name: STRUCTURED_OUTPUT_TOOL,
		label: "Structured output",
		description: "Return the final result of this task as JSON matching the required schema. Call it once.",
		parameters: schema as never,
		async execute(_id, params) {
			// Monotonic: the first valid capture wins; later calls cannot change the result.
			if (captured) throw new Error("structured_output was already captured; end your turn now.");
			const value = wrapped ? (params as { result?: unknown }).result : params;
			const serialized = JSON.stringify(value);
			if (serialized === undefined) throw new Error("structured_output received an undefined result.");
			fs.writeFileSync(file, serialized, { mode: 0o600, flag: "wx" });
			captured = true;
			return {
				content: [{ type: "text" as const, text: "Structured output captured. End your turn now." }],
				details: {},
			};
		},
	});
	nycode.on("before_agent_start", (event) => {
		if (addPromptSection(event, "structured-output", INSTRUCTION)) return;
		return { systemPrompt: `${event.systemPrompt}\n\n## Structured output\n\n${INSTRUCTION}` };
	});
}

/** Which eval-gated delegation fields the schema carries; off while settings are not readable (extension load). */
export function delegationFlags(nycode: ExtensionAPI): DelegationFlags {
	try {
		const settings = nycode.getSettings();
		return {
			fork: experimentalEnabled(settings, process.env, "subagentForkContext"),
			schema: experimentalEnabled(settings, process.env, "subagentOutputSchema"),
			...(experimentalEnabled(settings, process.env, "subagentV2") ? { v2: true } : {}),
		};
	} catch {
		return { fork: false, schema: false };
	}
}

/** The delegation of a single-mode call, or an error text when the call cannot carry it. */
export function delegationOf(
	params: SubagentParamsStatic,
	flags: DelegationFlags,
	ctx: ExtensionContext,
	batch: boolean,
): Delegation | string | undefined {
	const fork = flags.fork && params.forkContext === true;
	const schema = flags.schema ? params.outputSchema : undefined;
	if (!fork && schema === undefined) return undefined;
	if (batch || params.background === true)
		return "forkContext and outputSchema apply to a single foreground call only (agent + task, background: false).";
	if (schema !== undefined) {
		const error = outputSchemaError(schema);
		if (error) return error;
	}
	// A child that inherits a nearly full context has little room left for its own work.
	const percent = fork ? ctx.getContextUsage()?.percent : undefined;
	if (percent != null && percent > FORK_MAX_CONTEXT_PERCENT)
		return `forkContext is refused: this conversation already uses ${Math.round(percent)}% of the context window (limit ${FORK_MAX_CONTEXT_PERCENT}%). Delegate without forkContext and put what the child needs in task.`;
	return {
		...(fork
			? {
					fork: {
						entries: completedTurnPrefix(ctx.sessionManager.getBranch()),
						...(ctx.model ? { model: `${ctx.model.provider}/${ctx.model.id}${forkThinkingSuffix(ctx)}` } : {}),
					},
				}
			: {}),
		...(schema !== undefined ? { outputSchema: schema } : {}),
	};
}

const forkThinkingSuffix = (ctx: ExtensionContext): string => {
	const level = ctx.thinkingLevel;
	return level && level !== "off" ? `:${level}` : "";
};
