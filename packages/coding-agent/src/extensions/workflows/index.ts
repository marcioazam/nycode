/**
 * Dynamic Workflows extension:
 * - Registers the deferred `workflow` tool (`exposure: "deferred"`, 0 default tokens)
 * - Registers `/workflow [list|run|status|resume]` command
 * - Discovers `.nycode/workflows/*.js` (and `.claude/workflows/*.js`) in trusted projects only
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import { CONFIG_DIR_NAME, getAgentDir } from "../../config.ts";
import type { ExtensionAPI, ExtensionFactory } from "../../core/extensions/types.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";
import { listWorkflowJournals } from "./journal.ts";
import { runDeterministicWorkflow, type WorkflowAgentExecutor, type WorkflowAgentSpec } from "./runner.ts";

export interface DiscoveredWorkflow {
	name: string;
	filePath: string;
}

/** Discover `.nycode/workflows/*.js` and `.claude/workflows/*.js` strictly in trusted projects. */
export function discoverProjectWorkflows(cwd: string, projectTrusted: boolean): DiscoveredWorkflow[] {
	if (!projectTrusted) return [];
	const dirs = [path.join(cwd, CONFIG_DIR_NAME, "workflows"), path.join(cwd, ".claude", "workflows")];
	const found: DiscoveredWorkflow[] = [];
	const seen = new Set<string>();
	for (const dir of dirs) {
		if (!fs.existsSync(dir)) continue;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
			const name = entry.name.slice(0, -".js".length);
			if (seen.has(name)) continue;
			seen.add(name);
			found.push({ name, filePath: path.join(dir, entry.name) });
		}
	}
	return found.sort((a, b) => a.name.localeCompare(b.name));
}

export interface WorkflowsExtensionOptions {
	agentDir?: string;
	executeAgent?: WorkflowAgentExecutor;
	disableWorkflows?: boolean;
}

const WorkflowParams = Type.Object({
	script: Type.Optional(
		Type.String({
			description: "Inline JavaScript workflow body using agent(), parallel(), pipeline(), phase(), log(), args.",
		}),
	),
	file: Type.Optional(
		Type.String({ description: "Name or relative path of a .nycode/workflows/*.js script (trusted projects only)." }),
	),
	workflowId: Type.Optional(Type.String({ description: "Optional workflow ID to resume from its replay journal." })),
	args: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), { description: "JSON arguments exposed as `args`." }),
	),
	maxAgents: Type.Optional(Type.Number({ description: "Maximum agent calls (default 64, max 1000)." })),
	maxConcurrency: Type.Optional(Type.Number({ description: "Maximum concurrent agents (default 8, max 256)." })),
	maxBudgetUsd: Type.Optional(Type.Number({ description: "Maximum USD budget (default 10)." })),
});

function createDefaultExecutor(
	executeTool: (
		name: string,
		args: unknown,
		opts?: { signal?: AbortSignal },
	) => Promise<{ result: { content: Array<{ type: string; text?: string }> }; isError: boolean }>,
): WorkflowAgentExecutor {
	return async (spec: WorkflowAgentSpec, hooks) => {
		const outcome = await executeTool(
			"subagent",
			{
				agent: spec.agent ?? "general-purpose",
				task: spec.prompt,
				...(spec.model ? { model: spec.model } : {}),
				...(spec.fork ? { fork: true } : {}),
				...(spec.maxTurns ? { maxTurns: spec.maxTurns } : {}),
			},
			{ signal: hooks.signal },
		);
		hooks.onFirstStreamEvent();
		const text = outcome.result.content
			.filter(
				(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
			)
			.map((block) => block.text)
			.join("\n");
		if (outcome.isError) {
			throw new Error(text || "Subagent call failed");
		}
		return { output: text, costUsd: 0, aborted: hooks.signal.aborted };
	};
}

function isWorkflowsDisabled(nycode: ExtensionAPI, explicit?: boolean): boolean {
	if (explicit !== undefined) return explicit;
	try {
		const settings = nycode.getSettings() as Record<string, unknown>;
		return settings.disableWorkflows === true;
	} catch {
		return false;
	}
}

export function createWorkflowsExtension(options: WorkflowsExtensionOptions = {}): ExtensionFactory {
	return (nycode) => {
		if (options.disableWorkflows === true) return;
		const agentDir = options.agentDir ?? getAgentDir();

		nycode.registerTool({
			name: "workflow",
			label: "Workflow",
			description:
				"Run a deterministic multi-agent JavaScript workflow in QuickJS-WASM with agent(), parallel(), pipeline(), phase(), log(), args, prompt-cache stagger, and JSONL replay.",
			exposure: "deferred",
			parameters: WorkflowParams,
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				if (isWorkflowsDisabled(nycode, options.disableWorkflows)) {
					return {
						content: [{ type: "text", text: "Workflows are disabled by settings (disableWorkflows: true)." }],
						details: { ok: false },
					};
				}

				let script = params.script;
				if (!script && params.file) {
					if (!ctx.isProjectTrusted()) {
						return {
							content: [{ type: "text", text: "Cannot load project workflow scripts in an untrusted project." }],
							details: { ok: false },
						};
					}
					const fileParam = params.file;
					const normalizedFile = path.normalize(fileParam);
					const discovered = discoverProjectWorkflows(ctx.cwd, true);
					const matched = discovered.find(
						(w) =>
							w.name === fileParam ||
							path.basename(w.filePath) === fileParam ||
							path.relative(ctx.cwd, w.filePath) === normalizedFile,
					);
					if (!matched) {
						return {
							content: [{ type: "text", text: `Workflow file not found in trusted project: "${fileParam}"` }],
							details: { ok: false },
						};
					}
					try {
						script = fs.readFileSync(matched.filePath, "utf-8");
					} catch (err) {
						return {
							content: [
								{
									type: "text",
									text: `Failed to read workflow file "${fileParam}": ${err instanceof Error ? err.message : String(err)}`,
								},
							],
							details: { ok: false },
						};
					}
				}

				if (!script || script.trim().length === 0) {
					return {
						content: [{ type: "text", text: "Provide either `script` or `file` to run a workflow." }],
						details: { ok: false },
					};
				}

				const executor =
					options.executeAgent ?? createDefaultExecutor((name, args, opts) => ctx.executeTool(name, args, opts));
				const result = await runDeterministicWorkflow({
					...(params.workflowId !== undefined ? { workflowId: params.workflowId } : {}),
					script,
					...(params.args !== undefined ? { args: params.args } : {}),
					agentDir,
					...(params.maxAgents !== undefined ? { maxAgents: params.maxAgents } : {}),
					...(params.maxConcurrency !== undefined ? { maxConcurrency: params.maxConcurrency } : {}),
					...(params.maxBudgetUsd !== undefined ? { maxBudgetUsd: params.maxBudgetUsd } : {}),
					...(signal !== undefined ? { signal } : {}),
					executeAgent: executor,
				});

				const summaryText = result.ok
					? JSON.stringify({
							ok: true,
							workflowId: result.workflowId,
							value: result.value,
							agentsExecuted: result.agentsExecuted,
							agentsReplayed: result.agentsReplayed,
							totalCostUsd: result.totalCostUsd,
						})
					: `Workflow ${result.workflowId} failed: ${result.error?.name ? `${result.error.name}: ` : ""}${result.error?.message ?? "unknown error"}`;

				return {
					content: [{ type: "text", text: summaryText }],
					details: result,
				};
			},
		});

		nycode.registerCommand("workflow", {
			description: "List or inspect deterministic workflows (/workflow [list|status])",
			handler: async (args, ctx) => {
				const [sub = "list"] = args.trim().split(/\s+/).filter(Boolean);
				if (sub === "status") {
					const journals = listWorkflowJournals(agentDir);
					if (journals.length === 0) {
						ctx.ui.notify("No workflow runs recorded.", "info");
						return;
					}
					const lines = journals.map(
						(j) =>
							`  ${sanitizarTextoPlano(j.workflowId)} [${sanitizarTextoPlano(j.state)}] agents=${j.recordedAgentCalls} cost=$${j.totalCostUsd.toFixed(4)}`,
					);
					ctx.ui.notify(`Workflow runs (${journals.length}):\n${lines.join("\n")}`, "info");
					return;
				}
				const discovered = discoverProjectWorkflows(ctx.cwd, ctx.isProjectTrusted());
				if (discovered.length === 0) {
					ctx.ui.notify(
						ctx.isProjectTrusted()
							? "No project workflow scripts found in .nycode/workflows/."
							: "Project is not trusted; .nycode/workflows/ discovery is disabled.",
						"info",
					);
					return;
				}
				const lines = discovered.map(
					(w) => `  ${sanitizarTextoPlano(w.name)} (${sanitizarTextoPlano(w.filePath)})`,
				);
				ctx.ui.notify(`Discovered workflows (${discovered.length}):\n${lines.join("\n")}`, "info");
			},
		});
	};
}

export default createWorkflowsExtension();
