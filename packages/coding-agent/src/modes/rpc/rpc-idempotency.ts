/**
 * `promptId` idempotency for `prompt`, `steer` and `follow_up` (ADR-0030). `id` stays correlation-only: a client
 * that resends after a dropped pipe sets the same `promptId`, and the agent never sees the command twice.
 */

import type { RpcResponse } from "./rpc-types.ts";

/** Accepted commands remembered per process; the least recently replayed is forgotten first. */
export const PROMPT_ID_CAPACITY = 256;

/** Longest accepted `promptId`: keys are kept in memory, so a client cannot choose their size. */
export const MAX_PROMPT_ID_LENGTH = 256;

type Settle = (outcome: RpcResponse) => void;

export class PromptIdStore {
	private readonly accepted = new Map<string, RpcResponse>();
	private readonly pending = new Map<string, Settle[]>();

	/**
	 * Undefined when this is the first sight of the key: the caller runs the command and then calls `accept` or
	 * `reject`. Otherwise the response for the duplicate: the stored one (`replayed: true`) or, while the first
	 * command is still being accepted, whatever that one ends with.
	 */
	claim(command: string, promptId: string, id: string | undefined): Promise<RpcResponse> | undefined {
		const key = `${command}\0${promptId}`;
		const stored = this.accepted.get(key);
		if (stored) {
			this.accepted.delete(key);
			this.accepted.set(key, stored); // most recently used last
			return Promise.resolve(replayed(stored, id));
		}
		const waiters = this.pending.get(key);
		if (waiters) {
			return new Promise((resolve) => {
				waiters.push((outcome) => resolve(outcome.success ? replayed(outcome, id) : withId(outcome, id)));
			});
		}
		this.pending.set(key, []);
		return undefined;
	}

	/** Run a command that answers with its own return value (`steer`, `follow_up`) once per `promptId`. */
	async run(
		command: string,
		promptId: string | undefined,
		id: string | undefined,
		execute: () => Promise<RpcResponse>,
	): Promise<RpcResponse> {
		if (promptId === undefined) return execute();
		const duplicate = this.claim(command, promptId, id);
		if (duplicate) return duplicate;
		try {
			const response = await execute();
			this.accept(command, promptId, response);
			return response;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.reject(command, promptId, {
				...(id !== undefined ? { id } : {}),
				type: "response",
				command,
				success: false,
				error: message,
			});
			throw error;
		}
	}

	/** The command was accepted: remember its response. */
	accept(command: string, promptId: string, response: RpcResponse): void {
		this.settle(command, promptId, response);
		if (!response.success) return;
		const key = `${command}\0${promptId}`;
		// Stored without the client's `id` (a replay carries the resend's), so the LRU holds no client-sized data.
		this.accepted.set(key, withId(response, undefined));
		if (this.accepted.size > PROMPT_ID_CAPACITY) {
			const oldest = this.accepted.keys().next().value;
			if (oldest !== undefined) this.accepted.delete(oldest);
		}
	}

	/** The command failed before it was accepted (preflight error): nothing is stored, so a resend runs it again. */
	reject(command: string, promptId: string, response: RpcResponse): void {
		this.settle(command, promptId, response);
	}

	private settle(command: string, promptId: string, response: RpcResponse): void {
		const key = `${command}\0${promptId}`;
		const waiters = this.pending.get(key);
		this.pending.delete(key);
		for (const waiter of waiters ?? []) waiter(response);
	}
}

function withId(response: RpcResponse, id: string | undefined): RpcResponse {
	const { id: _first, ...rest } = response;
	return { ...rest, ...(id !== undefined ? { id } : {}) } as RpcResponse;
}

function replayed(response: RpcResponse, id: string | undefined): RpcResponse {
	return { ...withId(response, id), replayed: true } as RpcResponse;
}
