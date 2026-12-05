import type { Connection } from "../connection/connection.ts";
import { type ProgramTarget, sendToProgram, startProgram, writeToProgram } from "./program-request.ts";

export interface TerminalOptions {
	/** Working directory of the program; it must exist. */
	cwd: string;
	/** Program and arguments. Default: the user's shell (`SHELL` in `env` or the daemon's environment) as a login shell. */
	argv?: readonly string[];
	/** Added to the daemon's environment, or the whole environment with `inheritEnv: false`. Set `TERM` here. */
	env?: Record<string, string>;
	inheritEnv?: boolean;
	cols: number;
	rows: number;
	/** The terminal's raw output, in order. */
	onData: (bytes: Uint8Array) => void;
}

/** The foreground job of a terminal: its process group id, and its leader's name if the system tells. */
export interface TerminalForeground {
	pid: number;
	name?: string;
}

/**
 * A program running in a pseudo-terminal of a nycode-env daemon. It ends when the program exits, `close()` kills it, or
 * the connection is lost (the daemon then kills it).
 */
export class RemoteTerminal {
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

	/** Send input; once the terminal has ended, input is dropped. */
	write(data: Uint8Array | string): void {
		writeToProgram(this.#target, "ptyWrite", data);
	}

	/** Change the size; the program receives `SIGWINCH`. */
	resize(cols: number, rows: number): void {
		sendToProgram(this.#target, "ptyResize", { cols, rows });
	}

	/** Kill the program and everything in its session. */
	close(): void {
		this.#abort.abort();
	}

	/**
	 * The job in the terminal's foreground when it is not the program itself: what a shell runs, such as an editor.
	 * Undefined while the program is in front (a shell at its prompt). Rejects once the terminal has ended.
	 */
	async foreground(): Promise<TerminalForeground | undefined> {
		const { connection, id, session } = this.#target;
		const reply = await connection.request("ptyForeground", { target: id }, { session });
		const foreground = reply.json.foreground as { pid: number; name: string | null } | null;
		if (!foreground) return undefined;
		return { pid: foreground.pid, ...(foreground.name ? { name: foreground.name } : {}) };
	}
}

/** Start a program in a new pseudo-terminal of the daemon behind `connection`. */
export async function openTerminal(connection: Connection, options: TerminalOptions): Promise<RemoteTerminal> {
	const { id, session, pid, exited, abort } = await startProgram(
		connection,
		"pty",
		{
			cwd: options.cwd,
			...(options.argv === undefined ? {} : { argv: options.argv }),
			...(options.env === undefined ? {} : { env: options.env }),
			...(options.inheritEnv === undefined ? {} : { inheritEnv: options.inheritEnv }),
			cols: options.cols,
			rows: options.rows,
		},
		(_event, payload) => options.onData(payload),
	);
	return new RemoteTerminal(connection, id, session, pid, exited, abort);
}
