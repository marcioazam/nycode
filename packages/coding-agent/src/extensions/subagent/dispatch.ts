/**
 * Pure request dispatch helpers for the subagent tool: background registry operations
 * (send, resume, cancel, status), mode selection, and detachable foreground execution.
 */
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { SUBAGENT_CHANNEL } from "../_shared/events/subagent-events.ts";
import { errorMessage } from "../_shared/util/values.ts";
import { type ModeContext, runChainMode, runParallelMode, runSingleMode } from "./core/modes.ts";
import type { MakeDetails, SubagentMode, SubagentParamsStatic, ToolResult } from "./core/params.ts";
import type { SubagentDetails } from "./core/types.ts";
import { activeBackgroundRuns, MAX_BACKGROUND_RUNS, type ResumeBackgroundOptions } from "./fleet/background.ts";
import { raceDetach, reserveAutoBatchSlot } from "./fleet/detach.ts";
import { sendFromLead } from "./fleet/source.ts";
import { laneCorrelation } from "./fleet/tracker.ts";
import type { AgentConfig } from "./registry/agents.ts";
import { cancelResultText, resumeResultText, sendResultText, statusWithFleet } from "./registry/registry-text.ts";

const DETACHED_TEXT =
	"The user moved this subagent call to the background (Ctrl+B). It keeps running; its result arrives as a message when it finishes. Do not wait or poll for it: continue with other work or end your turn.";

const AUTO_DETACHED_TEXT =
	"This subagent call runs in the background so the user can keep using the main prompt. Its result arrives as a message when it finishes. Do not wait or poll for it: continue with other work or end your turn. Pass background: false to wait in the foreground.";

export type CompletionSink = Parameters<typeof resumeResultText>[2];

/** The answer to a resume, cancel or status request, which manage background runs
 * instead of starting one; undefined for a request that runs an agent. */
export function backgroundRegistryResult(
	params: SubagentParamsStatic,
	nycode: ExtensionAPI,
	notifyBackgroundCompletion: CompletionSink,
	makeDetails: MakeDetails,
	resumeOptions?: ResumeBackgroundOptions,
): ToolResult | undefined {
	if (params.send) {
		return {
			content: [{ type: "text", text: sendResultText(params.send, sendFromLead(params.send, params.task ?? "")) }],
			details: makeDetails("single")([]),
		};
	}

	if (params.resume) {
		const onResumed = (run: { id: string; agent: string }): void => {
			nycode.events.emit(SUBAGENT_CHANNEL, {
				phase: "start",
				agentType: run.agent,
				agentId: run.id,
				...laneCorrelation(),
			});
		};
		return {
			content: [
				{
					type: "text",
					text: resumeResultText(params.resume, params.task, notifyBackgroundCompletion, onResumed, resumeOptions),
				},
			],
			details: makeDetails("single")([]),
		};
	}

	if (params.cancel) {
		return { content: [{ type: "text", text: cancelResultText(params.cancel) }], details: makeDetails("single")([]) };
	}

	if (params.status) {
		return { content: [{ type: "text", text: statusWithFleet() }], details: makeDetails("single")([]) };
	}
	return undefined;
}

export function invalidModeResult(agents: AgentConfig[], makeDetails: MakeDetails): ToolResult {
	const available = agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
	return {
		content: [
			{
				type: "text",
				text: `Invalid parameters. Provide exactly one mode.\nAvailable agents: ${available}`,
			},
		],
		details: makeDetails("single")([]),
	};
}

export function requestedModes(params: SubagentParamsStatic): {
	hasChain: boolean;
	hasTasks: boolean;
	modeCount: number;
} {
	const hasChain = (params.chain?.length ?? 0) > 0;
	const hasTasks = (params.tasks?.length ?? 0) > 0;
	const hasSingle = Boolean(params.agent && params.task);
	const modeCount = Number(hasChain) + Number(hasTasks) + Number(hasSingle);
	return { hasChain, hasTasks, modeCount };
}

export function gateModeOf(hasChain: boolean, hasTasks: boolean): SubagentMode {
	if (hasChain) return "chain";
	if (hasTasks) return "parallel";
	return "single";
}

export function runForegroundMode(params: SubagentParamsStatic, mode: ModeContext): Promise<ToolResult> {
	if (params.chain?.length) return runChainMode(params.chain, mode);
	if (params.tasks?.length) return runParallelMode(params.tasks, mode);
	if (params.agent && params.task) return runSingleMode(params.agent, params.task, params.cwd, mode, params);
	// Unreachable: execute()'s modeCount === 1 guard returns before reaching here.
	throw new Error("subagent: exactly one mode must be set here; the mode guard should have returned");
}

/** Main session only: the call can be moved to the background (Ctrl+B) while it runs. On detach the
 * tool returns at once and the finished result reaches the model as one completion message. */
export async function runDetachableForeground(
	params: SubagentParamsStatic,
	mode: ModeContext,
	deliver: (text: string) => void,
	detachedDetails: SubagentDetails,
	autoDetach = false,
): Promise<ToolResult> {
	// Automatic batches hold a slot (shared cap with background singles) from before any child
	// starts until their result settles; a refusal is explicit, never a silent foreground run.
	const releaseSlot = autoDetach ? reserveAutoBatchSlot(activeBackgroundRuns()) : undefined;
	if (autoDetach && !releaseSlot) {
		return {
			content: [
				{
					type: "text",
					text: `Too many background runs (max ${MAX_BACKGROUND_RUNS} running, singles and batches together). Wait for one to finish, check {status: true}, or pass background: false to wait for this call in the foreground.`,
				},
			],
			details: detachedDetails,
		};
	}
	let handedOff = false;
	try {
		const out = await raceDetach(
			mode.signal,
			(signal, c) =>
				runForegroundMode(params, {
					...mode,
					signal,
					onUpdate:
						mode.onUpdate &&
						((partial) => {
							if (!c.isDetached) mode.onUpdate?.(partial);
						}),
				}),
			autoDetach,
		);
		switch (out.kind) {
			case "done":
				return out.done;
			default: {
				// "detached", the only other kind of DetachRaceResult
				const deliverResult = (r: ToolResult): void => {
					const first = r.content.find((part) => part.type === "text");
					deliver(
						`Background subagent call finished (${autoDetach ? "started in the background" : "moved to the background by the user with Ctrl+B"}):\n\n${first?.type === "text" ? first.text : "(no output)"}`,
					);
				};
				handedOff = true; // the slot is freed when the result settles, not when the turn ends
				void out.detached
					.then(deliverResult, (e) =>
						deliverResult({
							content: [{ type: "text", text: `Subagent call failed: ${errorMessage(e)}` }],
							details: detachedDetails,
						}),
					)
					.finally(() => releaseSlot?.());
				return {
					content: [{ type: "text", text: autoDetach ? AUTO_DETACHED_TEXT : DETACHED_TEXT }],
					details: detachedDetails,
				};
			}
		}
	} finally {
		if (!handedOff) releaseSlot?.();
	}
}
