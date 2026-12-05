import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connectionClosed, connectionLost, RemoteError, requestAborted } from "./remote-error.ts";
import { parseRemoteInfo, type RemoteInfo } from "./remote-info.ts";
import { REMOTE_TEXT_TAIL_CHARS, remoteTextTail } from "./remote-text.ts";
import {
	CANCEL,
	decodeFrameBody,
	ERROR,
	EVENT,
	encodeFrame,
	FRAME_HEADER_BYTES,
	type Frame,
	type Json,
	MAX_FRAME,
	PING,
	REQUEST,
	RESULT,
} from "./wire-frame.ts";

const PING_INTERVAL_MS = 5000;
/** The daemon pings every five seconds; this much silence means the connection is gone. */
const SILENCE_LIMIT_MS = 30_000;
/** How long starting the daemon and its `hello` may take. */
const START_TIMEOUT_MS = 60_000;
/**
 * How long an aborted request waits for the daemon's answer to its cancel before it settles as aborted on its own. A live
 * daemon answers within a round trip, with its own result (an `exec`'s spill file); a connection that died unnoticed (a
 * rebooting host) would otherwise hold the request until the keepalive gives up.
 */
const ABORT_GRACE_MS = 1000;
/** How much output is kept while looking for the sync line; what shell startup files print before it is dropped. */
const SYNC_SEARCH_BYTES = 1024 * 1024;

/** What a transport tells its connection; nothing after `end`. */
export interface TransportEvents {
	/**
	 * Bytes from the daemon as `nycode-env serve` writes them to stdout: its sync line `PI-ENV <token>\n` (anything before it
	 * is logged as noise), then frames. Chunk boundaries carry no meaning.
	 */
	data(chunk: Uint8Array): void;
	/** Diagnostic text (the daemon's stderr); the end of what arrives before `hello` is part of a failed start's error. */
	log(text: string): void;
	/** The stream ended: a message (the connection counts as lost) or the error to fail with. */
	end(reason: string | RemoteError): void;
}

/** A byte stream to one daemon, as its stdin and stdout are for `nycode-env serve --token <token>`. */
export interface Transport {
	/** Bytes to the daemon: frames, as on its stdin. */
	write(data: Uint8Array): void;
	/** Ends the stream; the daemon then kills everything it started for it, as on stdin EOF. */
	close(): void;
}

export type ConnectionOptions = (
	| {
			/**
			 * Command that starts the daemon, before its `serve --token <hex>` arguments, e.g. `["ssh", "-T", "--", "host",
			 * "~/.nycode/mobile/tools/nycode-env"]`. A function computes it at each start (detecting and deploying first, for
			 * example); its failure fails that start, and the next request tries again.
			 */
			command: readonly string[] | (() => Promise<readonly string[]>);
			transport?: undefined;
	  }
	| {
			/**
			 * Opens the byte stream to a daemon serving `token` (a relayed channel, say) instead of starting a command; its
			 * events may begin once it resolved. A rejection fails that start, and the next request tries again.
			 */
			transport: (token: string, events: TransportEvents) => Promise<Transport>;
			command?: undefined;
	  }
) & {
	/** Receives the daemon's and the transport's diagnostic output. */
	onLog?: (text: string) => void;
};

export interface Reply {
	json: Json;
	payload: Uint8Array;
	/** The daemon session that answered; handles from it are only valid while it lives. */
	session: number;
}

type Pending = {
	resolve: (value: Reply) => void;
	reject: (error: Error) => void;
	onEvent?: (json: Json, payload: Uint8Array) => void;
};

export interface RequestOptions {
	payload?: Uint8Array;
	/**
	 * Aborting while the connection starts rejects at once with code `aborted` (the start goes on for other requests);
	 * after the request was sent, it sends `cancel`, and the request settles with the daemon's result or error, or with
	 * code `aborted` if the daemon does not answer within a second.
	 */
	signal?: AbortSignal;
	/** Progress events of the request, such as `exec` output. */
	onEvent?: (json: Json, payload: Uint8Array) => void;
	/** The request's id and session, for `kill`. */
	onStart?: (id: number, session: number) => void;
	/**
	 * Only run in this daemon session, for requests on handles it opened. After the connection was lost and started
	 * again, such requests fail instead of reaching a daemon that never opened the handle.
	 */
	session?: number;
}

/** `promise`, or a rejection with code `aborted` as soon as `signal` aborts; `promise` itself goes on. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (signal === undefined) return promise;
	if (signal.aborted) return Promise.reject(requestAborted());
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(requestAborted());
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

/** One running daemon. */
class Session {
	readonly id: number;
	/** Set once the transport is open, before anything is written. */
	transport: Transport | undefined;
	readonly token: string;
	readonly pending = new Map<number, Pending>();
	/** Received bytes not yet parsed, without concatenating on every chunk. */
	chunks: Buffer[] = [];
	buffered = 0;
	synced = false;
	lastSeen = Date.now();
	timer: ReturnType<typeof setInterval> | undefined;
	live = true;
	stderrTail = "";

	constructor(id: number, token: string) {
		this.id = id;
		this.token = token;
	}

	/** The first `length` buffered bytes as one buffer, without consuming them; `length` is at most `buffered`. */
	peek(length: number): Buffer {
		let first = this.chunks[0];
		if (first === undefined || first.length < length) {
			first = Buffer.concat(this.chunks);
			this.chunks = [first];
		}
		return first.subarray(0, length);
	}

	consume(length: number): void {
		this.buffered -= length;
		let remaining = length;
		for (let first = this.chunks[0]; first !== undefined && remaining > 0; first = this.chunks[0]) {
			if (first.length <= remaining) {
				this.chunks.shift();
				remaining -= first.length;
			} else {
				this.chunks[0] = first.subarray(remaining);
				remaining = 0;
			}
		}
	}
}

/**
 * One connection to a nycode-env daemon: started lazily on the first request and started again after it is lost. Requests
 * in flight when it is lost fail with code `unknown`; for mutations their outcome is then unknown.
 */
export class Connection {
	readonly #options: ConnectionOptions;
	#session: Session | undefined;
	#ready: Promise<{ info: RemoteInfo; session: Session }> | undefined;
	#sessions = 0;
	#nextId = 1;
	#closed = false;

	constructor(options: ConnectionOptions) {
		this.#options = options;
	}

	/**
	 * Connect if needed and return what the daemon reported about its machine. Aborting `signal` stops waiting for the
	 * start (code `aborted`), not the start itself.
	 */
	async info(signal?: AbortSignal): Promise<RemoteInfo> {
		return (await untilAborted(this.#connect(), signal)).info;
	}

	/** Connect if needed and return the live session's id. */
	async session(): Promise<number> {
		return (await this.#connect()).session.id;
	}

	async request(op: string, json: Json, options: RequestOptions = {}): Promise<Reply> {
		if (options.session !== undefined) {
			const current = this.#session;
			if (current === undefined || current.id !== options.session || !current.live) {
				throw connectionLost("nycode-env connection lost");
			}
			return this.#send(current, op, json, options);
		}
		const { session } = await untilAborted(this.#connect(), options.signal);
		return this.#send(session, op, json, options);
	}

	/** Stop the daemon; it kills everything it started. */
	close(): void {
		this.#closed = true;
		if (this.#session) this.#teardown(this.#session, connectionClosed());
	}

	/** Kill one `exec` without aborting it. */
	kill(id: number, session: number): void {
		const current = this.#session;
		if (current?.id === session && current.live) this.#write(current, encodeFrame(CANCEL, id, { mode: "kill" }));
	}

	#connect(): Promise<{ info: RemoteInfo; session: Session }> {
		if (this.#closed) return Promise.reject(connectionClosed());
		if (this.#ready === undefined) {
			const ready = this.#start();
			this.#ready = ready;
			// A failed start is not remembered: the next request tries again.
			ready.catch(() => {
				if (this.#ready === ready) this.#ready = undefined;
			});
		}
		return this.#ready;
	}

	#send(session: Session, op: string, json: Json, options: RequestOptions): Promise<Reply> {
		if (!session.live) return Promise.reject(connectionLost("nycode-env connection lost"));
		const id = this.#nextId++;
		return new Promise((resolve, reject) => {
			let grace: ReturnType<typeof setTimeout> | undefined;
			const onAbort = () => {
				this.#write(session, encodeFrame(CANCEL, id, {}));
				grace = setTimeout(() => {
					// Unanswered: a late answer finds no pending request and is dropped.
					if (session.pending.get(id) !== pending) return;
					session.pending.delete(id);
					pending.reject(requestAborted());
				}, ABORT_GRACE_MS);
			};
			const done = () => {
				clearTimeout(grace);
				options.signal?.removeEventListener("abort", onAbort);
			};
			const pending: Pending = {
				resolve: (value) => {
					done();
					resolve(value);
				},
				reject: (error) => {
					done();
					reject(error);
				},
				...(options.onEvent ? { onEvent: options.onEvent } : {}),
			};
			session.pending.set(id, pending);
			options.signal?.addEventListener("abort", onAbort, { once: true });
			options.onStart?.(id, session.id);
			this.#write(session, encodeFrame(REQUEST, id, { ...json, op }, options.payload));
			if (options.signal?.aborted) onAbort();
		});
	}

	#write(session: Session, data: Buffer): void {
		if (session.live) session.transport?.write(data);
	}

	async #start(): Promise<{ info: RemoteInfo; session: Session }> {
		const token = randomBytes(16).toString("hex");
		const session = new Session(++this.#sessions, token);
		let ready = false;
		let fail: (error: Error) => void = () => {};
		const failed = new Promise<never>((_resolve, reject) => {
			fail = reject;
		});
		failed.catch(() => {});
		const events: TransportEvents = {
			data: (chunk) => this.#onData(session, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
			log: (text) => {
				if (!ready) session.stderrTail = (session.stderrTail + text).slice(-REMOTE_TEXT_TAIL_CHARS);
				this.#options.onLog?.(text);
			},
			end: (reason) => {
				const error = typeof reason === "string" ? connectionLost(reason) : reason;
				if (ready) this.#teardown(session, error);
				else fail(error);
			},
		};
		const option = this.#options;
		try {
			if (option.transport !== undefined) session.transport = await option.transport(token, events);
			else {
				const command = typeof option.command === "function" ? await option.command() : option.command;
				if (this.#closed) throw connectionClosed();
				session.transport = spawnTransport(command, token, events, () => ready);
			}
		} catch (error) {
			if (this.#closed) throw connectionClosed();
			// A transport's own errors stand; anything else failing the start is a spawn error the next request retries.
			if (error instanceof RemoteError && (option.transport !== undefined || error.code === "spawn_error"))
				throw error;
			const message = error instanceof Error ? error.message : String(error);
			throw new RemoteError({ code: "spawn_error", message, lost: true });
		}
		if (this.#closed) {
			session.transport.close();
			throw connectionClosed();
		}
		this.#session = session;
		const startTimer = setTimeout(
			() => fail(connectionLost(`nycode-env did not answer within ${START_TIMEOUT_MS / 1000} s`)),
			START_TIMEOUT_MS,
		);
		session.timer = setInterval(() => {
			this.#write(session, encodeFrame(PING, 0, {}));
			if (Date.now() - session.lastSeen > SILENCE_LIMIT_MS) {
				this.#teardown(session, connectionLost("nycode-env connection timed out"));
			}
		}, PING_INTERVAL_MS);
		session.timer.unref();
		try {
			const { json } = await Promise.race([this.#send(session, "hello", { protocol: 1 }, {}), failed]);
			if (json.protocol !== 1) throw connectionLost(`Unsupported protocol ${json.protocol}`);
			const info = parseRemoteInfo(json);
			ready = true;
			session.stderrTail = "";
			return { info, session };
		} catch (error) {
			// Add the captured stderr to whatever ended the start; only a pre-ready exit waits for it to drain. The
			// remote machine wrote that text, so only its sanitized tail is shown.
			const tail = remoteTextTail(session.stderrTail);
			const failure =
				error instanceof RemoteError
					? new RemoteError({
							...error.fields,
							message: tail === "" ? error.message : `${error.message}\nremote stderr:\n${tail}`,
						})
					: error instanceof Error
						? error
						: connectionLost(String(error));
			this.#teardown(session, failure);
			throw failure;
		} finally {
			clearTimeout(startTimer);
		}
	}

	#teardown(session: Session, error: Error): void {
		if (!session.live) return;
		session.live = false;
		clearInterval(session.timer);
		if (this.#session === session) {
			this.#session = undefined;
			this.#ready = undefined;
		}
		session.transport?.close();
		const pending = [...session.pending.values()];
		session.pending.clear();
		for (const request of pending) request.reject(error);
	}

	#onData(session: Session, chunk: Buffer): void {
		if (!session.live) return;
		session.lastSeen = Date.now();
		session.chunks.push(chunk);
		session.buffered += chunk.length;
		if (!session.synced) {
			// Shell startup files may print before the daemon runs; skip everything before its sync line.
			const marker = Buffer.from(`PI-ENV ${session.token}\n`, "utf8");
			const all = session.peek(session.buffered);
			const index = all.indexOf(marker);
			if (index === -1) {
				if (session.buffered > SYNC_SEARCH_BYTES) session.consume(session.buffered - marker.length);
				return;
			}
			const noise = all.subarray(0, index).toString("utf8").trim();
			if (noise !== "") this.#options.onLog?.(noise);
			session.consume(index + marker.length);
			session.synced = true;
		}
		while (session.live && session.buffered >= 4) {
			const length = session.peek(4).readUInt32BE(0);
			const frame =
				length < FRAME_HEADER_BYTES || length > MAX_FRAME
					? undefined
					: session.buffered < 4 + length
						? "incomplete"
						: decodeFrameBody(session.peek(4 + length).subarray(4));
			if (frame === "incomplete") return;
			if (frame === undefined) {
				this.#teardown(session, connectionLost("Corrupt frame from nycode-env"));
				return;
			}
			session.consume(4 + length);
			this.#dispatch(session, frame);
		}
	}

	#dispatch(session: Session, frame: Frame): void {
		const pending = session.pending.get(frame.id);
		if (frame.type === EVENT) {
			pending?.onEvent?.(frame.json, frame.payload);
			return;
		}
		if (frame.type !== RESULT && frame.type !== ERROR) return;
		if (pending === undefined) return;
		session.pending.delete(frame.id);
		if (frame.type === RESULT) pending.resolve({ json: frame.json, payload: frame.payload, session: session.id });
		else pending.reject(new RemoteError(frame.json));
	}
}

/**
 * The default transport: `command` with `serve --token <token>`, over its stdin and stdout. Before the daemon is ready
 * (`ready()`), its end waits for the pipes to close, so the error carries all of its stderr; after, the daemon's exit
 * ends it at once, even while a process it started keeps a pipe open.
 */
function spawnTransport(
	command: readonly string[],
	token: string,
	events: TransportEvents,
	ready: () => boolean,
): Transport {
	const [program, ...args] = command;
	if (program === undefined) throw new RemoteError({ code: "spawn_error", message: "No daemon command" });
	const child = spawn(program, [...args, "serve", "--token", token], { stdio: ["pipe", "pipe", "pipe"] });
	child.once("error", (error) =>
		events.end(
			ready()
				? connectionLost("nycode-env connection lost")
				: new RemoteError({ code: "spawn_error", message: error.message, lost: true }),
		),
	);
	child.stdout.on("data", (chunk: Buffer) => events.data(chunk));
	child.stderr.setEncoding("utf8").on("data", (text: string) => events.log(text));
	child.on("exit", () => {
		if (ready()) events.end("nycode-env connection lost");
	});
	child.once("close", (code) =>
		events.end(ready() ? "nycode-env connection lost" : `nycode-env exited with code ${code} before it was ready`),
	);
	child.stdin.on("error", () => {});
	return {
		write: (data) => child.stdin.write(data),
		close: () => {
			child.stdin.end();
			child.kill();
		},
	};
}
