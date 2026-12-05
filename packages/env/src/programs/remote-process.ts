import type { Connection } from "../connection/connection.ts";
import { RemoteError } from "../connection/remote-error.ts";
import { type ProgramTarget, sendToProgram, startProgram, writeToProgram } from "./program-request.ts";

export interface ProcessOptions {
	/** Working directory of the program; it must exist. */
	cwd: string;
	/** Program and arguments, run directly without a shell. */
	argv: readonly string[];
	/** Added to the daemon's environment, or the whole environment with `inheritEnv: false`. */
	env?: Record<string, string>;
	inheritEnv?: boolean;
	/** The program's stdout, raw bytes in order. */
	onStdout: (bytes: Uint8Array) => void;
	/** The program's stderr, raw bytes in order. */
	onStderr?: (bytes: Uint8Array) => void;
}

/**
 * A program running with plain pipes in a nycode-env daemon, for programs that speak a protocol on stdin and stdout. It
 * ends when the program exits, `close()` kills it, or the connection is lost (the daemon then kills it). When the
 * program exits, the daemon kills whatever it started in its process group, so a wrapper such as `npx` that exits
 * leaves nothing running.
 */
export class RemoteProcess {
	readonly pid: number;
	/** The exit code; rejects with the daemon's error, with code `aborted` after `close()`. */
	readonly exited: Promise<number>;
	readonly #target: ProgramTarget;
	readonly #abort: AbortController;

	constructor(
		connection: Connection,
		id: number,
		session: number,
		pid: number,
		exited: Promise<number>,
		abort: AbortController,
	) {
		this.#target = { connection, id, session };
		this.pid = pid;
		this.exited = exited;
		this.#abort = abort;
	}

	/** Write to the program's stdin, in order; once stdin is closed or the program has ended, input is dropped. */
	write(data: Uint8Array | string): void {
		writeToProgram(this.#target, "processWrite", data);
	}

	/** Close the program's stdin after the input written before it. */
	closeStdin(): void {
		sendToProgram(this.#target, "processCloseStdin");
	}

	/** Kill the program and its process group. */
	close(): void {
		this.#abort.abort();
	}
}

/**
 * Start a program with plain pipes in the daemon behind `connection`. Fails with `not_supported` when the daemon was
 * released before the `process` operation.
 */
export async function openProcess(connection: Connection, options: ProcessOptions): Promise<RemoteProcess> {
	if (!(await connection.info()).features?.includes("process")) {
		throw new RemoteError({
			code: "not_supported",
			message: "The nycode-env daemon cannot run processes; update it",
		});
	}
	const { id, session, pid, exited, abort } = await startProgram(
		connection,
		"process",
		{
			cwd: options.cwd,
			argv: options.argv,
			...(options.env === undefined ? {} : { env: options.env }),
			...(options.inheritEnv === undefined ? {} : { inheritEnv: options.inheritEnv }),
		},
		(event, payload) => {
			if (event.stream === "stderr") options.onStderr?.(payload);
			else options.onStdout(payload);
		},
	);
	return new RemoteProcess(connection, id, session, pid, exited, abort);
}
