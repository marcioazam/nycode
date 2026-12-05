import type { Connection } from "../connection/connection.ts";
import type { Json } from "../connection/wire-frame.ts";

/** Input larger than this goes to the daemon in several writes; frames are at most 16 MiB. */
const INPUT_CHUNK_BYTES = 1024 * 1024;

/** A running `pty` or `process` request, which follow-up operations name as their `target`. */
export interface ProgramTarget {
	connection: Connection;
	id: number;
	session: number;
}

/** A program the daemon started for a `pty` or `process` request. */
export interface StartedProgram extends ProgramTarget {
	pid: number;
	/** The exit code; rejects with the daemon's error, with code `aborted` once `abort` aborted. */
	exited: Promise<number>;
	/** Aborting kills the program. */
	abort: AbortController;
}

/**
 * Send a `pty` or `process` request and resolve once the daemon reports that the program runs. A failure before that
 * rejects; afterwards `exited` carries it. `onOutput` receives the program's output events.
 */
export function startProgram(
	connection: Connection,
	op: "pty" | "process",
	json: Json,
	onOutput: (event: Json, payload: Uint8Array) => void,
): Promise<StartedProgram> {
	const abort = new AbortController();
	const started = Promise.withResolvers<StartedProgram>();
	let request: { id: number; session: number } | undefined;
	const exited = connection
		.request(op, json, {
			signal: abort.signal,
			onStart: (id, session) => {
				request = { id, session };
			},
			onEvent: (event, payload) => {
				if (event.kind === "output") onOutput(event, payload);
				else if (event.kind === "started" && request) {
					started.resolve({ connection, ...request, pid: Number(event.pid), exited, abort });
				}
			},
		})
		.then((reply) => Number(reply.json.exitCode));
	// Failing before it started rejects the open; afterwards, `exited` carries it.
	exited.catch(started.reject);
	return started.promise;
}

/** Send a follow-up operation of a running program without waiting for its answer. */
export function sendToProgram(target: ProgramTarget, op: string, json: Json = {}, payload?: Uint8Array): void {
	target.connection
		.request(op, { ...json, target: target.id }, { session: target.session, ...(payload ? { payload } : {}) })
		// The program ended, its input is closed, or the connection is lost: `exited` reports the end.
		.catch(() => {});
}

/** Send `data` as the payloads of `op` requests, in order. */
export function writeToProgram(target: ProgramTarget, op: string, data: Uint8Array | string): void {
	const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
	for (let offset = 0; offset < bytes.length; offset += INPUT_CHUNK_BYTES) {
		sendToProgram(target, op, {}, bytes.subarray(offset, offset + INPUT_CHUNK_BYTES));
	}
}
