/**
 * Resilient asynchronous transcript mirror batcher for `SessionStore`.
 *
 * Supports `batched` (500 entries or 1 MiB) and `eager` flush modes, strict per-key
 * FIFO ordering, 3 attempts with 200ms/800ms backoff, 60s per-attempt timeout with
 * no post-timeout retry, and structured `session_writes_lost` reporting on definitive loss.
 */

import type {
	SessionKey,
	SessionStore,
	SessionStoreEntry,
	SessionStoreFlushMode,
	SessionWritesLostEvent,
} from "./types.ts";

export const DEFAULT_MAX_BATCH_ENTRIES = 500;
export const DEFAULT_MAX_BATCH_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [200, 800];
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 60_000;

export interface TranscriptMirrorBatcherOptions {
	readonly store: SessionStore;
	readonly flushMode?: SessionStoreFlushMode;
	readonly maxBatchEntries?: number;
	readonly maxBatchBytes?: number;
	readonly maxAttempts?: number;
	readonly retryDelaysMs?: readonly number[];
	readonly attemptTimeoutMs?: number;
	readonly onWritesLost?: (event: SessionWritesLostEvent) => void;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly now?: () => number;
}

interface QueuedEntry {
	readonly entry: SessionStoreEntry;
	readonly byteSize: number;
}

interface KeyQueueState {
	readonly key: SessionKey;
	readonly buffer: QueuedEntry[];
	bufferedBytes: number;
	draining: Promise<void> | null;
}

class AttemptTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`SessionStore.append timed out after ${timeoutMs}ms`);
		this.name = "AttemptTimeoutError";
	}
}

function serializeKeyId(key: SessionKey): string {
	return JSON.stringify([key.projectKey, key.sessionId, key.subpath ?? null]);
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref();
	});
}

function estimateEntryBytes(entry: SessionStoreEntry): number {
	return Buffer.byteLength(JSON.stringify(entry), "utf8") + 1;
}

export class TranscriptMirrorBatcher {
	private readonly store: SessionStore;
	private readonly flushMode: SessionStoreFlushMode;
	private readonly maxBatchEntries: number;
	private readonly maxBatchBytes: number;
	private readonly maxAttempts: number;
	private readonly retryDelaysMs: readonly number[];
	private readonly attemptTimeoutMs: number;
	private readonly onWritesLost?: (event: SessionWritesLostEvent) => void;
	private readonly sleep: (ms: number) => Promise<void>;
	private readonly now: () => number;
	private readonly queues = new Map<string, KeyQueueState>();

	constructor(options: TranscriptMirrorBatcherOptions) {
		this.store = options.store;
		this.flushMode = options.flushMode ?? "batched";
		this.maxBatchEntries = Math.max(1, options.maxBatchEntries ?? DEFAULT_MAX_BATCH_ENTRIES);
		this.maxBatchBytes = Math.max(1, options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES);
		this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
		this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
		this.attemptTimeoutMs = Math.max(1, options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS);
		this.onWritesLost = options.onWritesLost;
		this.sleep = options.sleep ?? defaultSleep;
		this.now = options.now ?? Date.now;
	}

	/** Enqueue one or more transcript entries for mirroring under `key`. */
	enqueue(key: SessionKey, entries: readonly SessionStoreEntry[]): void {
		if (entries.length === 0) {
			return;
		}
		const keyId = serializeKeyId(key);
		let state = this.queues.get(keyId);
		if (!state) {
			state = {
				key: {
					projectKey: key.projectKey,
					sessionId: key.sessionId,
					...(key.subpath !== undefined ? { subpath: key.subpath } : {}),
				},
				buffer: [],
				bufferedBytes: 0,
				draining: null,
			};
			this.queues.set(keyId, state);
		}
		for (const entry of entries) {
			const byteSize = estimateEntryBytes(entry);
			state.buffer.push({ entry, byteSize });
			state.bufferedBytes += byteSize;
		}
		if (
			this.flushMode === "eager" ||
			state.buffer.length >= this.maxBatchEntries ||
			state.bufferedBytes >= this.maxBatchBytes
		) {
			this.scheduleDrain(keyId, state);
		}
	}

	/** Number of entries currently buffered (not yet dispatched) for `key` or across all keys. */
	pendingCount(key?: SessionKey): number {
		if (key) {
			return this.queues.get(serializeKeyId(key))?.buffer.length ?? 0;
		}
		let total = 0;
		for (const state of this.queues.values()) {
			total += state.buffer.length;
		}
		return total;
	}

	/** Flush all buffered and in-flight writes for a specific `key` or for all keys. */
	async flush(key?: SessionKey): Promise<void> {
		if (key) {
			const keyId = serializeKeyId(key);
			const state = this.queues.get(keyId);
			if (!state) return;
			await this.drainUntilEmpty(keyId, state);
			return;
		}
		while (true) {
			const active: Promise<void>[] = [];
			for (const [keyId, state] of [...this.queues.entries()]) {
				if (state.buffer.length > 0 || state.draining !== null) {
					active.push(this.drainUntilEmpty(keyId, state));
				}
			}
			if (active.length === 0) {
				return;
			}
			await Promise.all(active);
		}
	}

	private async drainUntilEmpty(keyId: string, state: KeyQueueState): Promise<void> {
		while (state.buffer.length > 0 || state.draining !== null) {
			if (state.draining === null) {
				this.scheduleDrain(keyId, state);
			}
			if (state.draining !== null) {
				await state.draining;
			}
		}
	}

	private scheduleDrain(keyId: string, state: KeyQueueState): void {
		if (state.draining !== null) {
			return;
		}
		const run = this.drainLoop(state).finally(() => {
			state.draining = null;
			if (state.buffer.length === 0) {
				this.queues.delete(keyId);
			}
		});
		state.draining = run;
	}

	private takeNextBatch(state: KeyQueueState): SessionStoreEntry[] {
		const batch: SessionStoreEntry[] = [];
		let batchBytes = 0;
		while (state.buffer.length > 0 && batch.length < this.maxBatchEntries) {
			const next = state.buffer[0];
			if (!next) break;
			if (batch.length > 0 && batchBytes + next.byteSize > this.maxBatchBytes) {
				break;
			}
			state.buffer.shift();
			state.bufferedBytes = Math.max(0, state.bufferedBytes - next.byteSize);
			batch.push(next.entry);
			batchBytes += next.byteSize;
		}
		return batch;
	}

	private async drainLoop(state: KeyQueueState): Promise<void> {
		while (state.buffer.length > 0) {
			const batch = this.takeNextBatch(state);
			if (batch.length === 0) {
				break;
			}
			await this.writeBatchWithRetries(state.key, batch);
		}
	}

	private async attemptAppend(key: SessionKey, batch: readonly SessionStoreEntry[]): Promise<void> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				this.store.append(key, batch),
				new Promise<never>((_resolve, reject) => {
					timer = setTimeout(() => {
						reject(new AttemptTimeoutError(this.attemptTimeoutMs));
					}, this.attemptTimeoutMs);
				}),
			]);
		} finally {
			if (timer !== undefined) {
				clearTimeout(timer);
			}
		}
	}

	private async writeBatchWithRetries(key: SessionKey, batch: readonly SessionStoreEntry[]): Promise<void> {
		let lastError: unknown;
		for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
			try {
				await this.attemptAppend(key, batch);
				return;
			} catch (error) {
				lastError = error;
				// Timeout is never retried to avoid duplicate writes when the backend is slow.
				if (error instanceof AttemptTimeoutError) {
					break;
				}
				if (attempt + 1 < this.maxAttempts) {
					const delay = this.retryDelaysMs[attempt] ?? this.retryDelaysMs[this.retryDelaysMs.length - 1] ?? 200;
					await this.sleep(delay);
				}
			}
		}

		const event: SessionWritesLostEvent = {
			type: "session_writes_lost",
			key,
			droppedCount: batch.length,
			error: lastError instanceof Error ? lastError.message : String(lastError),
			timestamp: this.now(),
		};
		try {
			this.onWritesLost?.(event);
		} catch {
			// Listener failure must never crash the mirror drain loop.
		}
	}
}
