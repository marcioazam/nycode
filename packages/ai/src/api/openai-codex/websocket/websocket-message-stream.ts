// WebSocket message decoding into an ordered async stream of Codex events.

import { formatThrownValue } from "../../../utils/errors/diagnostics.ts";
import { CodexProtocolError } from "../codex-errors.ts";
import { closeWebSocketSilently, type WebSocketLike, type WebSocketListener } from "./websocket-connection.ts";
import { extractWebSocketCloseError, extractWebSocketError } from "./websocket-errors.ts";

async function decodeWebSocketData(data: unknown): Promise<string | null> {
	if (typeof data === "string") return data;
	if (data instanceof ArrayBuffer) {
		return new TextDecoder().decode(new Uint8Array(data));
	}
	if (ArrayBuffer.isView(data)) {
		const view = data as ArrayBufferView;
		return new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
	}
	if (data && typeof data === "object" && "arrayBuffer" in data) {
		const blobLike = data as { arrayBuffer: () => Promise<ArrayBuffer> };
		const arrayBuffer = await blobLike.arrayBuffer();
		return new TextDecoder().decode(new Uint8Array(arrayBuffer));
	}
	return null;
}

export interface WebSocketMessageStream extends AsyncIterable<Record<string, unknown>> {
	close(): void;
}

export function parseWebSocket(
	socket: WebSocketLike,
	signal?: AbortSignal,
	idleTimeoutMs?: number,
): WebSocketMessageStream {
	const queue: Record<string, unknown>[] = [];
	let pending: (() => void) | null = null;
	let done = false;
	let failed: Error | null = null;
	let sawCompletion = false;

	const wake = () => {
		if (!pending) return;
		const resolve = pending;
		pending = null;
		resolve();
	};

	// Decoding a Blob is asynchronous, so message, error and close events are chained: they take effect in the order the
	// socket fired them, and a close event cannot overtake a completion message that is still being decoded.
	let ordered: Promise<void> = Promise.resolve();
	const inOrder = (handler: () => void | Promise<void>) => {
		ordered = ordered.then(handler).catch((cause: unknown) => {
			failed ??= cause instanceof Error ? cause : new Error(formatThrownValue(cause));
			done = true;
			wake();
		});
	};

	const onMessage: WebSocketListener = (event) => {
		inOrder(async () => {
			let text: string | null = null;
			try {
				if (!event || typeof event !== "object" || !("data" in event)) return;
				text = await decodeWebSocketData((event as { data?: unknown }).data);
				if (!text) return;
				const parsed = JSON.parse(text) as Record<string, unknown>;
				const type = typeof parsed.type === "string" ? parsed.type : "";
				if (type === "response.completed" || type === "response.done" || type === "response.incomplete") {
					sawCompletion = true;
					done = true;
				}
				queue.push(parsed);
				wake();
			} catch (cause) {
				failed = new CodexProtocolError(`Invalid Codex WebSocket JSON: ${formatThrownValue(cause)}`, {
					cause,
					payload: text,
				});
				done = true;
				wake();
			}
		});
	};

	const onError: WebSocketListener = (event) => {
		inOrder(() => {
			failed = extractWebSocketError(event);
			done = true;
			wake();
		});
	};

	const onClose: WebSocketListener = (event) => {
		inOrder(() => {
			if (sawCompletion) {
				done = true;
				wake();
				return;
			}
			if (!failed) {
				failed = extractWebSocketCloseError(event);
			}
			done = true;
			wake();
		});
	};

	const onAbort = () => {
		failed = new Error("Request was aborted");
		done = true;
		wake();
	};

	let cleanedUp = false;
	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		socket.removeEventListener("message", onMessage);
		socket.removeEventListener("error", onError);
		socket.removeEventListener("close", onClose);
		signal?.removeEventListener("abort", onAbort);
	};

	// Attach listeners eagerly so frames dispatched synchronously during socket.send() are never missed.
	socket.addEventListener("message", onMessage);
	socket.addEventListener("error", onError);
	socket.addEventListener("close", onClose);
	signal?.addEventListener("abort", onAbort);

	async function* iterate(): AsyncGenerator<Record<string, unknown>> {
		try {
			while (true) {
				if (signal?.aborted) {
					throw new Error("Request was aborted");
				}
				const next = queue.shift();
				if (next !== undefined) {
					yield next;
					continue;
				}
				if (done) break;
				let timeout: ReturnType<typeof setTimeout> | undefined;
				await new Promise<void>((resolve, reject) => {
					pending = resolve;
					if (idleTimeoutMs !== undefined && idleTimeoutMs > 0) {
						timeout = setTimeout(() => {
							const error = new Error(`WebSocket idle timeout after ${idleTimeoutMs}ms`);
							failed = error;
							done = true;
							pending = null;
							closeWebSocketSilently(socket, 1000, "idle_timeout");
							reject(error);
						}, idleTimeoutMs);
					}
				}).finally(() => {
					if (timeout) {
						clearTimeout(timeout);
					}
				});
			}

			if (failed) {
				throw failed;
			}
			if (!sawCompletion) {
				throw new Error("WebSocket stream closed before response.completed");
			}
		} finally {
			cleanup();
		}
	}

	return {
		[Symbol.asyncIterator]: () => iterate(),
		close: cleanup,
	};
}
