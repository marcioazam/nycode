/**
 * Channel and payload for the plan-mode state the plan-mode extension publishes on
 * Nycode's shared extension event bus. Hooks report Claude's permission_mode from it;
 * Nycode loads extensions without a shared module cache, so state rides the bus.
 */

import { isRecord } from "../util/values.ts";

export const PLAN_MODE_CHANNEL = "nycode:plan-mode";

export interface PlanModeState {
	active: boolean;
}

export function isPlanModeState(data: unknown): data is PlanModeState {
	return isRecord(data) && typeof data.active === "boolean";
}

/**
 * Executing plan <-> `todo` tool list synchronization (kept aligned with plan steps without gaps).
 * The plan is the source of truth: plan-mode publishes steps on PLAN_STEPS_CHANNEL on each change
 * and on session restore; the todo extension mirrors each step into a linked item (`planStep`).
 * Completing a linked item publishes TODO_STEP_DONE_CHANNEL, which plan-mode handles like [DONE:n].
 * Both extensions have separate module caches, so state travels over the shared event bus.
 */

export const PLAN_STEPS_CHANNEL = "nycode:plan-steps";
export const TODO_STEP_DONE_CHANNEL = "nycode:todo-step-done";

export interface PlanStep {
	step: number;
	text: string;
	completed: boolean;
}

export interface PlanStepsEvent {
	/** Publishing session id: a listener reused across RPC sessions ignores events from another session. */
	session?: string;
	/** Active execution flag: linked items mirror `steps` while true and are cleared otherwise. */
	executing: boolean;
	steps: PlanStep[];
}

export function isPlanStepsEvent(data: unknown): data is PlanStepsEvent {
	return isRecord(data) && typeof data.executing === "boolean" && Array.isArray(data.steps);
}

// Todo sync contract (todo.sync): the todo extension owns the list; run/subagent/turn-check talk to it over the bus.

export type TodoStatus = "pending" | "in_progress" | "completed" | "failed" | "blocked" | "cancelled";

/** An outside event (background run, background subagent) asks the todo extension for an item or reports its end. */
export const TODO_EXTERNAL_CHANNEL = "nycode:todo-external";

export type TodoExternalEvent =
	| { op: "add"; linkId: string; text: string }
	| { op: "finish"; linkId: string; ok: boolean; detail?: string; stopped?: boolean };

export function isTodoExternalEvent(data: unknown): data is TodoExternalEvent {
	if (!isRecord(data) || typeof data.linkId !== "string") return false;
	if (data.op === "add") return typeof data.text === "string";
	return data.op === "finish" && typeof data.ok === "boolean";
}

/** Request/reply over the bus: the todo extension answers synchronously through `reply`. */
export const TODO_TURN_STATE_CHANNEL = "nycode:todo-turn-state";

export interface TodoSyncItem {
	id: number;
	text: string;
	status: TodoStatus;
	reason?: string;
	/** Plan step the item mirrors; unset = the model's own item. */
	planStep?: number;
	/** Background event the item waits for. */
	linkId?: string;
}

export interface ExternalFinish {
	linkId: string;
	ok: boolean;
	detail?: string;
	/** Ended because someone stopped it: the item is cancelled, not failed. */
	stopped?: boolean;
}

export interface TodoTurnState {
	items: readonly TodoSyncItem[];
	/** Finished background events not yet announced; reading them clears them. */
	takeFinished(): ExternalFinish[];
}

export interface TodoTurnStateRequest {
	reply(state: TodoTurnState): void;
}

/** Reads the todo extension's state; undefined when it is not loaded. */
export function readTodoTurnState(events: { emit(channel: string, data: unknown): void }): TodoTurnState | undefined {
	let state: TodoTurnState | undefined;
	const request: TodoTurnStateRequest = {
		reply: (s) => {
			state = s;
		},
	};
	events.emit(TODO_TURN_STATE_CHANNEL, request);
	return state;
}
