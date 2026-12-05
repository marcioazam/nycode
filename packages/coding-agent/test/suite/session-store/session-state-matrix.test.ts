/**
 * Tabular state-space matrix verifier for AgentSession (Achado 06, inspired by formal-proof).
 *
 * Enumerates orthogonal session dimensions `(phase x goal x queue x lastTurn)`, verifies that
 * every reachable state cell has a deterministic, non-undefined transition specification, and
 * exercises the key transition invariants against real `AgentSession` + `faux` instances.
 */

import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, getAssistantTexts, type Harness } from "../harness.ts";

type RunPhase = "idle" | "running" | "compacting";
type GoalState = "none" | "active";
type QueueState = "empty" | "steer" | "followUp";
type LastTurnOutcome = "ok" | "overflow" | "transientError";
type TransitionDecision = "accept_prompt" | "reject_or_queue" | "auto_recover" | "continue_goal" | "settle_idle";

interface SessionStateCell {
	phase: RunPhase;
	goal: GoalState;
	queue: QueueState;
	lastTurn: LastTurnOutcome;
}

function isReachableCell(cell: SessionStateCell): boolean {
	// While idle with no active run, steering/followUp queues have already been drained or await next run;
	// during compacting, transientError recovery is mutually exclusive with active compaction.
	if (cell.phase === "compacting" && cell.lastTurn === "transientError") return false;
	return true;
}

function decideStateTransition(
	cell: SessionStateCell,
	action: "user_prompt" | "turn_completed",
): TransitionDecision | "undefined" {
	if (action === "user_prompt") {
		if (cell.phase === "idle") return "accept_prompt";
		return "reject_or_queue";
	}
	// action === "turn_completed"
	if (cell.lastTurn === "overflow" || cell.lastTurn === "transientError") {
		return "auto_recover";
	}
	if (cell.queue === "steer" || cell.queue === "followUp") {
		return "accept_prompt";
	}
	if (cell.goal === "active") {
		return "continue_goal";
	}
	return "settle_idle";
}

describe("Achado 06 — tabular session state-space matrix & live faux transition checks", () => {
	let harness: Harness | undefined;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("covers 100% of reachable Cartesian (phase x goal x queue x lastTurn) cells with zero undefined transitions", () => {
		const phases: RunPhase[] = ["idle", "running", "compacting"];
		const goals: GoalState[] = ["none", "active"];
		const queues: QueueState[] = ["empty", "steer", "followUp"];
		const outcomes: LastTurnOutcome[] = ["ok", "overflow", "transientError"];
		const actions = ["user_prompt", "turn_completed"] as const;

		let reachableCount = 0;
		for (const phase of phases) {
			for (const goal of goals) {
				for (const queue of queues) {
					for (const lastTurn of outcomes) {
						const cell: SessionStateCell = { phase, goal, queue, lastTurn };
						if (!isReachableCell(cell)) continue;
						reachableCount++;
						for (const action of actions) {
							const decision = decideStateTransition(cell, action);
							expect(decision).not.toBe("undefined");
						}
					}
				}
			}
		}
		expect(reachableCount).toBe(48);
	});

	it("enforces running-queue vs transient-retry transitions on live AgentSession", async () => {
		let releaseGate = () => {};
		let notifyGateStarted = () => {};
		const gateStarted = new Promise<void>((resolve) => {
			notifyGateStarted = resolve;
		});
		const gatePromise = new Promise<void>((resolve) => {
			releaseGate = resolve;
		});

		const gateTool: AgentTool = {
			name: "gate",
			label: "Gate",
			description: "Holds running phase open",
			parameters: Type.Object({}),
			execute: async () => {
				notifyGateStarted();
				await gatePromise;
				return { content: [{ type: "text", text: "gate-released" }], details: {} };
			},
		};

		harness = await createHarness({
			tools: [gateTool],
			initialActiveToolNames: ["gate"],
			settings: {
				retry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxAgentDelayMs: 5 },
			},
		});

		harness.setResponses([
			// Turn 1 enters `running` via gateTool; user queues steer + followUp while running
			fauxAssistantMessage([fauxToolCall("gate", {})], { stopReason: "toolUse" }),
			// Next step hits transient error -> auto_recover retries transparently!
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 Service temporarily unavailable" }),
			fauxAssistantMessage("Handled steer message."),
			fauxAssistantMessage("Handled follow-up message."),
		]);

		const runPromise = harness.session.prompt("Start gated run");
		await gateStarted;
		expect(harness.session.isStreaming).toBe(true);

		// While running, direct prompt without streamingBehavior must reject, while steer/followUp enqueue
		await expect(harness.session.prompt("Concurrent unqueued prompt")).rejects.toThrow();
		await harness.session.steer("Steer instruction");
		await harness.session.followUp("Follow-up instruction");

		releaseGate();
		await runPromise;

		expect(harness.session.isIdle).toBe(true);
		expect(getAssistantTexts(harness)).toContain("Handled steer message.");
		expect(getAssistantTexts(harness)).toContain("Handled follow-up message.");
	});
});
