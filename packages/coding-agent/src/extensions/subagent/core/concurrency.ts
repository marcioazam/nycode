/**
 * Bounded fan-out for parallel subagent runs: the task cap the tool advertises, an
 * epoch-damped AIMD concurrency controller (reducing on HTTP 429 bursts without collapsing to 1
 * and recovering additively after clean completions), and deterministic ProviderStop fail-fast
 * so sibling queued tasks do not keep spawning into dead credentials or missing models.
 */

export const MAX_PARALLEL_TASKS = 8;
export const DEFAULT_PREFIX_STAGGER_MS = 5_000;

export function resolvePrefixStaggerMs(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env.NYCODE_SUBAGENT_PREFIX_STAGGER_MS;
	if (raw === undefined || raw.trim() === "") return DEFAULT_PREFIX_STAGGER_MS;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_PREFIX_STAGGER_MS;
	return Math.floor(parsed);
}

export interface PrefixStaggerCallbacks {
	/** Signal that this item received its first assistant response (or exited) to release same-prefix peers. */
	onFirstResponse: () => void;
}

interface PrefixGate {
	promise: Promise<void>;
	release: () => void;
}

function createPrefixGate(): PrefixGate {
	let released = false;
	let resolveGate!: () => void;
	const promise = new Promise<void>((resolve) => {
		resolveGate = resolve;
	});
	return {
		promise,
		release: () => {
			if (released) return;
			released = true;
			resolveGate();
		},
	};
}

function waitForGateOrTimeout(gate: Promise<void>, timeoutMs: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (signal) signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, timeoutMs);
		if (signal) signal.addEventListener("abort", finish, { once: true });
		void gate.then(finish);
	});
}

const DEFAULT_IDLE_RESET_MS = 5 * 60_000;
const AIMD_MULTIPLICATIVE_FACTOR = 0.75;

export type ProviderStopReason = "auth_failed" | "quota_exhausted" | "model_unavailable";

export class ProviderStopError extends Error {
	readonly reason: ProviderStopReason;

	constructor(reason: ProviderStopReason, message: string) {
		super(message);
		this.name = "ProviderStopError";
		this.reason = reason;
	}
}

const AUTH_STOP_PATTERN =
	/\b(?:401|403)\b.*(?:unauthorized|authentication_error|invalid[_\s-]?api[_\s-]?key|invalid token)|"type"\s*:\s*"authentication_error"|"(?:error_)?code"\s*:\s*"?(?:1001|1002|1003|1004|1006)(?![0-9])/i;
const MODEL_UNAVAILABLE_STOP_PATTERN = /"(?:error_)?code"\s*:\s*"?(?:3006|3007)(?![0-9])|model_not_found/i;
const QUOTA_STOP_PATTERN = /\binsufficient_quota\b|"(?:error_)?code"\s*:\s*"?(?:1113|1308|1309)(?![0-9])/i;
const RATE_LIMIT_SIGNAL_PATTERN =
	/(?<![a-z0-9])429(?![a-z0-9])|rate[\s_-]?limit|too many requests|"(?:error_)?code"\s*:\s*"?(?:1302|1303|1305)(?![0-9])/i;

export function classifyProviderStopReason(errorMessage: string | undefined): ProviderStopReason | undefined {
	if (!errorMessage) return undefined;
	if (AUTH_STOP_PATTERN.test(errorMessage)) return "auth_failed";
	if (MODEL_UNAVAILABLE_STOP_PATTERN.test(errorMessage)) return "model_unavailable";
	if (QUOTA_STOP_PATTERN.test(errorMessage)) return "quota_exhausted";
	return undefined;
}

export function isRateLimitSignal(errorMessage: string | undefined): boolean {
	if (!errorMessage || classifyProviderStopReason(errorMessage) !== undefined) return false;
	return RATE_LIMIT_SIGNAL_PATTERN.test(errorMessage);
}

export interface AimdConcurrencyOptions {
	initialLimit: number;
	maxLimit?: number;
	minLimit?: number;
	idleResetMs?: number;
	now?: () => number;
}

/**
 * Epoch-damped AIMD concurrency controller:
 * - Multiple 429s observed from the same `epoch` reduce `limit` only once (`floor(limit * 0.75)`).
 * - Clean completions in the current `epoch` increment `limit` by `+1` per full window up to `maxLimit`.
 * - Optional `cooldownUntil` freezes new launches during a server `Retry-After` window.
 */
export class AimdConcurrencyController {
	private currentLimit: number;
	private readonly initialLimit: number;
	private readonly maxLimit: number;
	private readonly minLimit: number;
	private readonly idleResetMs: number;
	private readonly now: () => number;
	private currentEpoch = 0;
	private lastReducedEpoch = -1;
	private successesInEpoch = 0;
	private cooldownUntilMs = 0;
	private lastActiveAtMs: number;
	private inFlightCount = 0;
	private readonly waiters: Array<() => void> = [];

	constructor(options: AimdConcurrencyOptions) {
		this.minLimit = Math.max(1, options.minLimit ?? 1);
		this.maxLimit = Math.max(this.minLimit, options.maxLimit ?? options.initialLimit);
		this.initialLimit = Math.min(this.maxLimit, Math.max(this.minLimit, options.initialLimit));
		this.currentLimit = this.initialLimit;
		this.idleResetMs = options.idleResetMs ?? DEFAULT_IDLE_RESET_MS;
		this.now = options.now ?? Date.now;
		this.lastActiveAtMs = this.now();
	}

	get limit(): number {
		this.maybeResetAfterIdle();
		return this.currentLimit;
	}

	get epoch(): number {
		return this.currentEpoch;
	}

	get inFlight(): number {
		return this.inFlightCount;
	}

	get cooldownRemainingMs(): number {
		return Math.max(0, this.cooldownUntilMs - this.now());
	}

	private maybeResetAfterIdle(): void {
		const now = this.now();
		if (this.inFlightCount === 0 && now - this.lastActiveAtMs >= this.idleResetMs) {
			this.currentLimit = this.initialLimit;
			this.successesInEpoch = 0;
		}
	}

	onRateLimit(observedEpoch: number, retryAfterMs = 0): number {
		const now = this.now();
		this.lastActiveAtMs = now;
		if (retryAfterMs > 0) {
			this.cooldownUntilMs = Math.max(this.cooldownUntilMs, now + retryAfterMs);
		}
		if (observedEpoch > this.lastReducedEpoch) {
			const reduced = Math.floor(this.currentLimit * AIMD_MULTIPLICATIVE_FACTOR);
			this.currentLimit = Math.max(
				this.minLimit,
				reduced === this.currentLimit && this.currentLimit > this.minLimit ? this.currentLimit - 1 : reduced,
			);
			this.lastReducedEpoch = observedEpoch;
			this.currentEpoch = Math.max(this.currentEpoch + 1, observedEpoch + 1);
			this.successesInEpoch = 0;
		}
		return this.currentLimit;
	}

	onSuccess(observedEpoch: number): number {
		this.lastActiveAtMs = this.now();
		if (observedEpoch !== this.currentEpoch) return this.currentLimit;
		if (this.currentLimit >= this.maxLimit) return this.currentLimit;
		this.successesInEpoch++;
		if (this.successesInEpoch >= this.currentLimit) {
			this.currentLimit = Math.min(this.maxLimit, this.currentLimit + 1);
			this.successesInEpoch = 0;
			this.drainWaiters();
		}
		return this.currentLimit;
	}

	async acquire(signal?: AbortSignal): Promise<number> {
		this.maybeResetAfterIdle();
		while (true) {
			if (signal?.aborted) {
				const err = new Error("Aborted");
				err.name = "AbortError";
				throw err;
			}
			const cooldownMs = this.cooldownRemainingMs;
			if (cooldownMs > 0) {
				await abortableWait(cooldownMs, signal);
				continue;
			}
			if (this.inFlightCount < this.currentLimit) {
				this.inFlightCount++;
				this.lastActiveAtMs = this.now();
				return this.currentEpoch;
			}
			await new Promise<void>((resolve, reject) => {
				const onWake = () => {
					signal?.removeEventListener("abort", onAbort);
					resolve();
				};
				const onAbort = () => {
					const idx = this.waiters.indexOf(onWake);
					if (idx >= 0) this.waiters.splice(idx, 1);
					const err = new Error("Aborted");
					err.name = "AbortError";
					reject(err);
				};
				this.waiters.push(onWake);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
	}

	release(): void {
		this.inFlightCount = Math.max(0, this.inFlightCount - 1);
		this.lastActiveAtMs = this.now();
		this.drainWaiters();
	}

	private drainWaiters(): void {
		while (this.inFlightCount < this.currentLimit && this.waiters.length > 0) {
			const next = this.waiters.shift();
			next?.();
		}
	}
}

function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			const err = new Error("Aborted");
			err.name = "AbortError";
			reject(err);
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			const err = new Error("Aborted");
			err.name = "AbortError";
			reject(err);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export interface MapWithConcurrencyOptions<TOut> {
	controller?: AimdConcurrencyController;
	signal?: AbortSignal;
	/** Inspect a completed item outcome to feed AIMD or trigger ProviderStop for queued items. */
	classifyOutcome?: (result: TOut) => { rateLimited?: boolean; providerStop?: ProviderStopError };
	/** Synthesize a cancelled result for queued items skipped after ProviderStop. */
	onProviderStopSkipped?: (stopError: ProviderStopError, index: number) => TOut;
}

export async function mapWithConcurrencyLimit<TIn, TOut>(
	items: TIn[],
	concurrency: number,
	fn: (item: TIn, index: number) => Promise<TOut>,
	options?: MapWithConcurrencyOptions<TOut>,
): Promise<TOut[]> {
	if (items.length === 0) return [];
	const maxPool = Math.max(1, Math.min(concurrency, items.length));
	const controller =
		options?.controller ?? new AimdConcurrencyController({ initialLimit: maxPool, maxLimit: maxPool });
	const results: TOut[] = new Array(items.length);
	const entries = items.map((item, index) => ({ item, index }));
	let nextIndex = 0;
	let providerStop: ProviderStopError | undefined;

	const workers = new Array(maxPool).fill(null).map(async () => {
		while (true) {
			const entry = entries[nextIndex++];
			if (!entry) return;
			const { item, index: current } = entry;
			if (providerStop) {
				if (options?.onProviderStopSkipped) {
					results[current] = options.onProviderStopSkipped(providerStop, current);
					continue;
				}
				throw providerStop;
			}
			const observedEpoch = await controller.acquire(options?.signal);
			try {
				if (providerStop) {
					if (options?.onProviderStopSkipped) {
						results[current] = options.onProviderStopSkipped(providerStop, current);
						continue;
					}
					throw providerStop;
				}
				const out = await fn(item, current); // NOSONAR typescript:S9382 - each worker of the pool runs its items one at a time
				results[current] = out;
				const feedback = options?.classifyOutcome?.(out);
				if (feedback?.providerStop) {
					providerStop ??= feedback.providerStop;
				} else if (feedback?.rateLimited) {
					controller.onRateLimit(observedEpoch);
				} else {
					controller.onSuccess(observedEpoch);
				}
			} catch (error) {
				if (error instanceof ProviderStopError) {
					providerStop ??= error;
					if (options?.onProviderStopSkipped) {
						results[current] = options.onProviderStopSkipped(providerStop, current);
						continue;
					}
				}
				throw error;
			} finally {
				controller.release();
			}
		}
	});
	await Promise.all(workers);
	return results;
}

/**
 * Bounded fan-out with prompt-cache prefix stagger: the first item for each `groupKey` starts
 * immediately and warms the shared prefix cache; subsequent items sharing the same `groupKey`
 * wait until the leader signals `onFirstResponse()` (or exits) or `staggerMs` elapses, whichever
 * happens first. Items in different groups never block each other. `staggerMs <= 0` disables stagger.
 */
export async function mapWithConcurrencyAndPrefixStagger<TIn, TOut>(
	items: TIn[],
	concurrency: number,
	getGroupKey: (item: TIn, index: number) => string,
	staggerMs: number,
	fn: (item: TIn, index: number, callbacks: PrefixStaggerCallbacks) => Promise<TOut>,
	signal?: AbortSignal,
	options?: MapWithConcurrencyOptions<TOut>,
): Promise<TOut[]> {
	if (staggerMs <= 0) {
		return mapWithConcurrencyLimit(
			items,
			concurrency,
			(item, index) => fn(item, index, { onFirstResponse: () => {} }),
			options,
		);
	}
	// The stagger runs inside the AIMD pool, so rate-limit damping and provider stops still apply to every item.
	const groupGates = new Map<string, PrefixGate>();
	return mapWithConcurrencyLimit(
		items,
		concurrency,
		async (item, index) => {
			const groupKey = getGroupKey(item, index);
			const existingGate = groupGates.get(groupKey);
			if (!existingGate) {
				const gate = createPrefixGate();
				groupGates.set(groupKey, gate);
				try {
					return await fn(item, index, { onFirstResponse: gate.release });
				} finally {
					gate.release();
				}
			}
			await waitForGateOrTimeout(existingGate.promise, staggerMs, signal);
			return fn(item, index, { onFirstResponse: () => {} });
		},
		options,
	);
}
