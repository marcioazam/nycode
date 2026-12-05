// Debug Adapter Protocol client over a child process's stdio (audit finding 23): Content-Length
// framing, request/response correlation and an event waiter. Node only (no Bun.listen).

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnProcess } from "../../process/child-process.ts";

/** A DAP event, response, or reverse request decoded from wire JSON. */
export type DapMessage = { type: string; seq: number; [key: string]: unknown };
type DapResponse = DapMessage & { request_seq: number; success: boolean; message?: string; body?: unknown };
export type DapEvent = DapMessage & { event: string; body?: Record<string, unknown> };

/** Largest header section accepted before `\r\n\r\n`. */
export const MAX_HEADER_BYTES = 8 * 1024;
/** Largest frame body accepted from an adapter; a bigger Content-Length is a broken or hostile adapter. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
/** Maximum unread events buffered in memory; oldest events are dropped first. */
export const MAX_QUEUED_EVENTS = 1000;

export type DecodeFramesResult = {
	frames: string[];
	rest: Buffer;
	error?: string;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Encode one DAP JSON payload with a byte-accurate `Content-Length` header. */
export function encodeDapFrame(message: Record<string, unknown>): Buffer {
	const body = Buffer.from(JSON.stringify(message), "utf8");
	return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

/** Decode all complete `Content-Length` frames from `buffer`, returning leftover bytes or a framing error. */
export function decodeDapFrames(buffer: Buffer): DecodeFramesResult {
	const frames: string[] = [];
	let rest = buffer;
	for (;;) {
		const headerEnd = rest.indexOf("\r\n\r\n");
		if (headerEnd < 0) {
			if (rest.length > MAX_HEADER_BYTES) {
				return { frames, rest: Buffer.alloc(0), error: "header exceeds maximum size" };
			}
			return { frames, rest };
		}
		if (headerEnd > MAX_HEADER_BYTES) {
			return { frames, rest: Buffer.alloc(0), error: "header exceeds maximum size" };
		}
		const headerText = rest.subarray(0, headerEnd).toString("ascii");
		let length: number | undefined;
		for (const line of headerText.split("\r\n")) {
			const match = /^Content-Length:\s*(\d+)\s*$/i.exec(line);
			if (match?.[1] !== undefined) {
				length = Number(match[1]);
				break;
			}
		}
		if (length === undefined || !Number.isSafeInteger(length) || length < 0 || length > MAX_FRAME_BYTES) {
			return { frames, rest: Buffer.alloc(0), error: "invalid or oversized Content-Length" };
		}
		const start = headerEnd + 4;
		if (rest.length < start + length) return { frames, rest };
		frames.push(rest.subarray(start, start + length).toString("utf8"));
		rest = rest.subarray(start + length);
	}
}

/** Parse one wire JSON payload into a validated DAP message object, or `undefined` when malformed. */
export function parseDapMessage(raw: string): DapMessage | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!isPlainRecord(parsed) || typeof parsed.type !== "string" || typeof parsed.seq !== "number") {
		return undefined;
	}
	return { ...parsed, type: parsed.type, seq: parsed.seq };
}

/** One debug adapter process and its session. */
export class DapClient {
	private readonly child: ChildProcessWithoutNullStreams;
	private buffer: Buffer = Buffer.alloc(0);
	private seq = 1;
	private readonly pending = new Map<number, { resolve: (r: DapResponse) => void; reject: (e: Error) => void }>();
	private readonly events: DapEvent[] = [];
	private eventWaiters: Array<() => void> = [];
	private exited: Error | undefined;
	/** Adapter stderr, kept for error messages (last 4 KB). */
	stderr = "";

	constructor(command: string, args: string[], cwd: string) {
		// spawnProcess is cross-spawn on Windows, where npm-installed adapters are .cmd shims.
		this.child = spawnProcess(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
		this.child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
		this.child.stderr.on("data", (chunk: Buffer) => {
			this.stderr = (this.stderr + chunk.toString("utf8")).slice(-4096);
		});
		this.child.stdin.on("error", (error: Error) => this.fail(error));
		this.child.on("error", (error: Error) => this.fail(error));
		this.child.on("exit", (code) =>
			this.fail(new Error(`debug adapter exited (code ${code ?? "?"}) ${this.stderr.trim()}`.trim())),
		);
	}

	/** Send a request; resolves with the response body, rejects on failure, abort, or timeout. */
	async request(
		command: string,
		args: Record<string, unknown> = {},
		timeoutMs = 30_000,
		signal?: AbortSignal,
	): Promise<unknown> {
		if (this.exited) throw this.exited;
		if (signal?.aborted) throw new Error(`${command}: aborted`);
		const seq = this.seq++;
		const frame = encodeDapFrame({ seq, type: "request", command, arguments: args });
		const response = new Promise<DapResponse>((resolve, reject) => {
			const cleanup = () => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
			};
			const onAbort = () => {
				if (this.pending.delete(seq)) {
					cleanup();
					reject(new Error(`${command}: aborted`));
				}
			};
			const timer = setTimeout(() => {
				if (this.pending.delete(seq)) {
					cleanup();
					reject(new Error(`${command}: no response in ${timeoutMs} ms`));
				}
			}, timeoutMs);
			timer.unref();
			signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(seq, {
				resolve: (res) => {
					cleanup();
					resolve(res);
				},
				reject: (err) => {
					cleanup();
					reject(err);
				},
			});
		});
		this.writeFrame(frame);
		const result = await response;
		if (!result.success) throw new Error(`${command} failed: ${result.message ?? "unknown error"}`);
		return result.body;
	}

	/** The first queued event whose name is in `names` (removed from the queue), waiting up to `timeoutMs`. */
	async waitForEvent(
		names: readonly string[],
		timeoutMs: number,
		signal?: AbortSignal,
	): Promise<DapEvent | undefined> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const index = this.events.findIndex((event) => names.includes(event.event));
			if (index >= 0) return this.events.splice(index, 1)[0];
			if (this.exited || signal?.aborted) return undefined;
			const remaining = deadline - Date.now();
			if (remaining <= 0) return undefined;
			await new Promise<void>((resolve) => {
				let settled = false;
				const wake = () => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", wake);
					const waiterIndex = this.eventWaiters.indexOf(wake);
					if (waiterIndex >= 0) this.eventWaiters.splice(waiterIndex, 1);
					resolve();
				};
				const timer = setTimeout(wake, remaining);
				timer.unref();
				signal?.addEventListener("abort", wake, { once: true });
				this.eventWaiters.push(wake);
			});
		}
	}

	/** Output events received so far (program stdout/stderr), drained. */
	takeOutput(): string {
		const out: string[] = [];
		const remaining: DapEvent[] = [];
		for (const event of this.events) {
			if (event.event === "output") {
				out.push(String(event.body?.output ?? ""));
			} else {
				remaining.push(event);
			}
		}
		this.events.splice(0, this.events.length, ...remaining);
		return out.join("");
	}

	/** Stop the adapter process. */
	kill(): void {
		this.child.kill();
	}

	private fail(error: Error): void {
		if (!this.exited) this.exited = error;
		for (const { reject } of this.pending.values()) reject(this.exited);
		this.pending.clear();
		this.wakeEventWaiters();
	}

	private writeFrame(frame: Buffer): void {
		if (this.child.stdin.destroyed || !this.child.stdin.writable) {
			this.fail(new Error("debug adapter stdin closed"));
			return;
		}
		this.child.stdin.write(frame);
	}

	private onData(chunk: Buffer): void {
		const decoded = decodeDapFrames(Buffer.concat([this.buffer, chunk]));
		this.buffer = decoded.rest;
		for (const raw of decoded.frames) {
			const message = parseDapMessage(raw);
			if (!message) continue; // wire input: drop malformed frames
			if (message.type === "response") {
				if (typeof message.request_seq !== "number" || typeof message.success !== "boolean") continue;
				const response: DapResponse = {
					...message,
					request_seq: message.request_seq,
					success: message.success,
					...(typeof message.message === "string" ? { message: message.message } : {}),
					...(message.body !== undefined ? { body: message.body } : {}),
				};
				const entry = this.pending.get(response.request_seq);
				if (entry) {
					this.pending.delete(response.request_seq);
					entry.resolve(response);
				}
			} else if (message.type === "event") {
				if (typeof message.event !== "string") continue;
				const event: DapEvent = {
					...message,
					event: message.event,
					...(isPlainRecord(message.body) ? { body: message.body } : {}),
				};
				if (this.events.length >= MAX_QUEUED_EVENTS) this.events.shift();
				this.events.push(event);
				this.wakeEventWaiters();
			} else if (message.type === "request") {
				// Reverse requests (runInTerminal, startDebugging) are not supported: answer so the adapter goes on.
				this.writeFrame(
					encodeDapFrame({
						seq: this.seq++,
						type: "response",
						request_seq: message.seq,
						success: false,
						command: typeof message.command === "string" ? message.command : "",
						message: "not supported",
					}),
				);
			}
		}
		if (decoded.error !== undefined) {
			this.fail(new Error(`debug adapter framing error: ${decoded.error}`));
			this.child.kill();
		}
	}

	private wakeEventWaiters(): void {
		const waiters = this.eventWaiters;
		this.eventWaiters = [];
		for (const wake of waiters) wake();
	}
}
