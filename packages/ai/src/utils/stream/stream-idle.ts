import type { ProviderEnv } from "../../types/request-options.ts";
import { getProviderEnvValue } from "../provider-env.ts";

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 900_000;

export class StreamIdleTimeoutError extends Error {
	readonly timeoutMs: number;
	readonly phase: "first_event" | "idle";

	constructor(timeoutMs: number, phase: "first_event" | "idle") {
		super(
			phase === "first_event"
				? `Stream timed out waiting for first event after ${timeoutMs}ms`
				: `Stream idle timeout after ${timeoutMs}ms`,
		);
		this.name = "StreamIdleTimeoutError";
		this.timeoutMs = timeoutMs;
		this.phase = phase;
	}
}

// Optional fields accept an explicit `undefined` (`withEnvStreamIdleTimeout` forwards its optional signal).
export interface StreamIdleTimeoutOptions {
	/** Per-chunk idle timeout in ms (`0` disables). Defaults to `DEFAULT_STREAM_IDLE_TIMEOUT_MS`. */
	idleTimeoutMs?: number | undefined;
	/** Optional first-event (TTFB) timeout in ms; defaults to `idleTimeoutMs`. */
	firstEventTimeoutMs?: number | undefined;
	/** Aborting rejects with the signal's reason, also while the source is stalled in `next()`. */
	signal?: AbortSignal | undefined;
	onTimeout?: ((error: StreamIdleTimeoutError) => void) | undefined;
}

/**
 * Wrap an async iterable of SSE/stream chunks with configurable first-event and
 * per-chunk idle watchdogs. Timers are `unref()`'d and always cleared on exit.
 */
export async function* withStreamIdleTimeout<T>(
	source: AsyncIterable<T>,
	options: StreamIdleTimeoutOptions = {},
): AsyncGenerator<T> {
	const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
	const firstEventTimeoutMs = options.firstEventTimeoutMs ?? idleTimeoutMs;
	if (idleTimeoutMs <= 0 && firstEventTimeoutMs <= 0) {
		yield* source;
		return;
	}

	const iterator = source[Symbol.asyncIterator]();
	let sawEvent = false;
	// Set when a timeout or an abort ended the wait for a `next()` that may never settle.
	let abandoned = false;
	let waiting = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const signal = options.signal;
	let onAbort: (() => void) | undefined;
	const abortPromise = signal
		? new Promise<never>((_resolve, reject) => {
				onAbort = () => {
					if (waiting) abandoned = true;
					reject(signal.reason);
				};
				signal.addEventListener("abort", onAbort, { once: true });
			})
		: undefined;
	// Never awaited unless a wait is racing it: an abort outside a wait must not be an unhandled rejection.
	abortPromise?.catch(() => {});

	const clearWatchdog = () => {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	};

	try {
		while (true) {
			signal?.throwIfAborted();
			const phase = sawEvent ? "idle" : "first_event";
			const activeTimeoutMs = sawEvent ? idleTimeoutMs : firstEventTimeoutMs;
			let result: IteratorResult<T>;
			if (activeTimeoutMs > 0) {
				let rejectTimeout!: (error: StreamIdleTimeoutError) => void;
				const timeoutPromise = new Promise<never>((_resolve, reject) => {
					rejectTimeout = reject;
				});
				timer = setTimeout(() => {
					abandoned = true;
					const err = new StreamIdleTimeoutError(activeTimeoutMs, phase);
					options.onTimeout?.(err);
					rejectTimeout(err);
				}, activeTimeoutMs);
				timer.unref?.();
				waiting = true;
				try {
					result = await Promise.race(
						abortPromise ? [iterator.next(), timeoutPromise, abortPromise] : [iterator.next(), timeoutPromise],
					);
				} finally {
					waiting = false;
					clearWatchdog();
				}
			} else {
				waiting = true;
				try {
					result = await (abortPromise ? Promise.race([iterator.next(), abortPromise]) : iterator.next());
				} finally {
					waiting = false;
				}
			}
			if (result.done) break;
			sawEvent = true;
			yield result.value;
		}
	} finally {
		clearWatchdog();
		if (onAbort) signal?.removeEventListener("abort", onAbort);
		if (abandoned) {
			// An async generator queues return() behind the next() that stalled, so awaiting it would
			// hang forever: ask the source to close and leave without waiting.
			iterator.return?.()?.catch(() => {});
		} else {
			await iterator.return?.();
		}
	}
}

/** Idle timeout set by `NYCODE_STREAM_IDLE_MS`; 0 (watchdog off) when unset or not a positive integer. */
export function streamIdleTimeoutMsFromEnv(env?: ProviderEnv): number {
	const raw = getProviderEnvValue("NYCODE_STREAM_IDLE_MS", env);
	const ms = raw === undefined ? 0 : Number(raw);
	return Number.isInteger(ms) && ms > 0 ? ms : 0;
}

/** Apply the `NYCODE_STREAM_IDLE_MS` watchdog to a provider stream; returns `source` itself when it is off. */
export function withEnvStreamIdleTimeout<T>(
	source: AsyncIterable<T>,
	env: ProviderEnv | undefined,
	signal?: AbortSignal,
): AsyncIterable<T> {
	const idleTimeoutMs = streamIdleTimeoutMsFromEnv(env);
	return idleTimeoutMs > 0 ? withStreamIdleTimeout(source, { idleTimeoutMs, signal }) : source;
}
