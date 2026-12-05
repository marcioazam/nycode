/**
 * Idle compaction controller: compacts large interactive sessions during human pauses
 * to avoid paying a cold prompt-cache write when the user returns.
 */

export const DEFAULT_IDLE_COMPACT_MINUTES = 65;
export const DEFAULT_IDLE_COMPACT_THRESHOLD_RATIO = 0.5;
export const MIN_IDLE_COMPACT_ENV_TOKENS = 100_000;
export const IDLE_COMPACTED_NOTICE = "Compacted while idle, before the prompt cache expired";

export interface IdleCompactionClock {
	now(): number;
	setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
	clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

const DEFAULT_CLOCK: IdleCompactionClock = {
	now: () => Date.now(),
	setTimeout: (fn, ms) => {
		const timer = setTimeout(fn, ms);
		timer.unref?.();
		return timer;
	},
	clearTimeout: (timer) => clearTimeout(timer),
};

export interface IdleCompactionConfig {
	/** Minutes of inactivity before idle compaction fires (0 disables). */
	idleMinutes?: number;
	/** Fraction of effective context window required before idle compaction triggers. Default 0.50. */
	idleThresholdRatio?: number;
	enabled?: boolean;
}

export interface IdleCompactionHost {
	hasUI: boolean;
	isStreaming: () => boolean;
	isCompacting: () => boolean;
	hasPendingMessages: () => boolean;
	getContextTokens: () => number | null | undefined;
	getEffectiveWindow: () => number | undefined;
	getLeafId: () => string | null;
	isCacheWarmerEligible?: () => boolean;
	cancelCacheWarmer?: () => void;
	compact: () => Promise<unknown>;
	/** Applies a still-valid background summary (`CompactionPrecompute.take()`); true when it did, so no new request runs. */
	applyPrecomputed?: () => Promise<boolean>;
	onCompacted?: (notice: string) => void;
	onError?: (error: Error) => void;
	getConfig: () => IdleCompactionConfig;
	env?: NodeJS.ProcessEnv;
	clock?: IdleCompactionClock;
}

export interface IdleCompactionState {
	armed: boolean;
	lastCompactedLeafId: string | null;
	scheduledAt?: number;
}

/**
 * Compute the token threshold for idle compaction.
 * Honors `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (100,000 floor) when set;
 * otherwise uses `Math.floor(effectiveWindow * idleThresholdRatio)`.
 */
export function computeIdleCompactionThreshold(
	effectiveWindow: number,
	idleThresholdRatio = DEFAULT_IDLE_COMPACT_THRESHOLD_RATIO,
	env: NodeJS.ProcessEnv = process.env,
): number {
	const rawEnv = env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS?.trim();
	if (rawEnv) {
		const parsed = Number(rawEnv);
		if (Number.isSafeInteger(parsed) && parsed > 0) return Math.max(MIN_IDLE_COMPACT_ENV_TOKENS, parsed);
	}
	return Math.floor(effectiveWindow * Math.min(1, Math.max(0, idleThresholdRatio)));
}

const MAX_TIMEOUT_MS = 2_147_483_647;

/** Schedules at most one background compaction per idle leaf in interactive sessions. */
export class IdleCompactionController {
	private readonly host: IdleCompactionHost;
	private readonly clock: IdleCompactionClock;
	private readonly env: NodeJS.ProcessEnv;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private scheduledAt: number | undefined;
	private lastCompactedLeafId: string | null = null;
	private disposed = false;
	private running = false;

	constructor(host: IdleCompactionHost) {
		this.host = host;
		this.clock = host.clock ?? DEFAULT_CLOCK;
		this.env = host.env ?? process.env;
	}

	get state(): IdleCompactionState {
		return {
			armed: this.timer !== undefined,
			lastCompactedLeafId: this.lastCompactedLeafId,
			...(this.scheduledAt !== undefined ? { scheduledAt: this.scheduledAt } : {}),
		};
	}

	onAgentSettled(): void {
		this.cancel();
		const idleMinutes = this.enabledIdleMinutes();
		if (idleMinutes === undefined) return;
		const delayMs = Math.round(idleMinutes * 60_000);
		this.scheduledAt = this.clock.now() + delayMs;
		this.scheduleHop();
	}

	private scheduleHop(): void {
		if (this.scheduledAt === undefined) return;
		const remaining = this.scheduledAt - this.clock.now();
		if (remaining <= 0) {
			this.timer = undefined;
			this.scheduledAt = undefined;
			void this.checkAndRunNow();
			return;
		}
		const hopMs = Math.min(remaining, MAX_TIMEOUT_MS);
		this.timer = this.clock.setTimeout(() => {
			this.timer = undefined;
			this.scheduleHop();
		}, hopMs);
	}

	onCacheWarmerIdleStopped(): void {
		if (this.running || this.timer !== undefined || this.enabledIdleMinutes() === undefined) return;
		void this.checkAndRunNow();
	}

	onUserActivity(): void {
		this.cancel();
	}

	cancel(): void {
		if (this.timer !== undefined) {
			this.clock.clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.scheduledAt = undefined;
	}

	onSessionSwitch(): void {
		this.cancel();
		this.lastCompactedLeafId = null;
	}

	dispose(): void {
		this.disposed = true;
		this.cancel();
	}

	async checkAndRunNow(): Promise<boolean> {
		if (this.running || this.enabledIdleMinutes() === undefined) return false;
		if (this.host.isStreaming() || this.host.isCompacting() || this.host.hasPendingMessages()) return false;
		if (this.host.isCacheWarmerEligible && !this.host.isCacheWarmerEligible()) return false;

		const leafId = this.host.getLeafId();
		if (!leafId || leafId === this.lastCompactedLeafId) return false;

		const effectiveWindow = this.host.getEffectiveWindow();
		const tokens = this.host.getContextTokens();
		if (effectiveWindow === undefined || effectiveWindow <= 0 || tokens == null) return false;

		const ratio = this.host.getConfig().idleThresholdRatio ?? DEFAULT_IDLE_COMPACT_THRESHOLD_RATIO;
		if (tokens < computeIdleCompactionThreshold(effectiveWindow, ratio, this.env)) return false;

		this.running = true;
		this.lastCompactedLeafId = leafId;
		this.host.cancelCacheWarmer?.();
		try {
			if (!(await this.host.applyPrecomputed?.())) await this.host.compact();
			this.host.onCompacted?.(IDLE_COMPACTED_NOTICE);
			return true;
		} catch (error) {
			this.host.onError?.(error instanceof Error ? error : new Error(String(error)));
			return false;
		} finally {
			this.running = false;
		}
	}

	private enabledIdleMinutes(): number | undefined {
		if (this.disposed || !this.host.hasUI || this.env.NYCODE_SUBAGENT === "1") return undefined;
		const config = this.host.getConfig();
		if (config.enabled === false) return undefined;
		const minutes = config.idleMinutes ?? DEFAULT_IDLE_COMPACT_MINUTES;
		return Number.isFinite(minutes) && minutes > 0 ? minutes : undefined;
	}
}
