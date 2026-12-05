/**
 * Cache-preserving fork subagent mode: validates `fork: true` parameters, writes a
 * fork snapshot manifest inheriting the parent prefix/history, runs one child, and cleans up.
 */

import type { ExtensionAPI, ExtensionContext } from "../../../../core/extensions/types.ts";
import { resolveNycodeSettings } from "../../../../core/settings/settings-nycode.ts";
import { sanitizeSubagentOutput, sanitizeSubagentText } from "../../../_shared/util/sanitize-output.ts";
import { capForContext } from "../../../_shared/web/output-guard.ts";
import { enabled as prefixCache1hEnabled } from "../../../prefix-cache-1h/index.ts";
import { formatForkDirective, removeForkSnapshot, writeForkSnapshot } from "../../fork/fork-snapshot.ts";
import { getFinalOutput } from "../../render/render.ts";
import { forkAgent } from "../child.ts";
import type { ModeContext } from "../modes.ts";
import type { SubagentParamsStatic, ToolResult } from "../params.ts";
import { runSingleAgent } from "../run.ts";

/** Validate `fork: true` constraints: single mode with task only, incompatible with agent/tasks/chain/resume. */
export function validateForkParams(params: SubagentParamsStatic): string | undefined {
	if (process.env.NYCODE_SUBAGENT_FORK === "0") {
		return "Subagent fork mode is disabled (NYCODE_SUBAGENT_FORK=0).";
	}
	if (params.agent) return 'fork: true cannot be combined with "agent"; the forked child inherits the parent session.';
	if ((params.tasks?.length ?? 0) > 0) return 'fork: true cannot be combined with "tasks" (parallel mode).';
	if ((params.chain?.length ?? 0) > 0) return 'fork: true cannot be combined with "chain" (sequential mode).';
	if (params.resume || params.cancel || params.status || params.send) {
		return "fork: true cannot be combined with resume, cancel, status, or send.";
	}
	if (!params.task?.trim()) return 'fork: true requires "task" describing the forked assignment.';
	return undefined;
}

/** Run a cache-preserving forked subagent inheriting the parent's exact prefix and history. */
export async function runForkMode(
	params: SubagentParamsStatic,
	ctx: ExtensionContext,
	toolCallId: string,
	mode: ModeContext,
	nycode: ExtensionAPI,
): Promise<ToolResult> {
	const invalid = validateForkParams(params);
	if (invalid) {
		return { content: [{ type: "text", text: invalid }], details: mode.makeDetails("single")([]) };
	}
	const prefix1h = prefixCache1hEnabled(
		ctx.hasUI,
		resolveNycodeSettings(nycode.getSettings?.(), process.env).harness.prefixCache1h,
		process.env,
	);
	const thinkingLevel = nycode.getThinkingLevel?.();
	const snapshot = writeForkSnapshot(ctx, toolCallId, {
		activeTools: nycode.getActiveTools(),
		...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
		prefixCache1h: prefix1h,
	});
	const syntheticAgent = forkAgent({});
	try {
		const result = await runSingleAgent({
			defaultCwd: mode.defaultCwd,
			agents: [syntheticAgent],
			agentName: syntheticAgent.name,
			task: formatForkDirective(params.task ?? ""),
			...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
			...(mode.signal !== undefined ? { signal: mode.signal } : {}),
			...(mode.onUpdate !== undefined ? { onUpdate: mode.onUpdate } : {}),
			makeDetails: mode.makeDetails("single"),
			...(mode.onPhase !== undefined ? { onPhase: mode.onPhase } : {}),
			skillRoots: mode.skillRoots,
			availableModels: mode.availableModels,
			projectApproved: mode.projectApproved,
			...(mode.onUsage !== undefined ? { onUsage: mode.onUsage } : {}),
			...(params.isolation !== undefined ? { isolation: params.isolation } : {}),
			...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
			forkSnapshot: { manifestPath: snapshot.manifestPath, manifest: snapshot.manifest },
		});
		const isError = result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted";
		if (isError) {
			const errorMsg = sanitizeSubagentText(
				result.errorMessage || result.stderr || getFinalOutput(result.messages) || "(no output)",
			).text;
			return {
				content: [
					{ type: "text", text: capForContext(`Forked agent ${result.stopReason || "failed"}: ${errorMsg}`) },
				],
				details: mode.makeDetails("single")([result]),
			};
		}
		const raw = getFinalOutput(result.messages);
		const sanitized = raw ? sanitizeSubagentOutput(raw, { agent: result.agent }).text : "(no output)";
		return {
			content: [{ type: "text", text: capForContext(sanitized) }],
			details: mode.makeDetails("single")([result]),
		};
	} finally {
		removeForkSnapshot(snapshot);
	}
}
