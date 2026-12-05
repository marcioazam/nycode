/**
 * Prompt-cache fan-out stagger coordinator for `parallel()` workflow batches.
 *
 * Holds agents `2..N` sharing a prefix cache key until agent #1 emits its first
 * stream event OR `prefixStaggerMs` (default 5000ms, override via
 * `NYCODE_WORKFLOW_PREFIX_STAGGER_MS`) elapses — preventing `N` cold cache writes.
 */

export const DEFAULT_PREFIX_STAGGER_MS = 5_000;
export const MAX_PREFIX_STAGGER_MS = 60_000;

export function resolvePrefixStaggerMs(overrideMs?: number, env: NodeJS.ProcessEnv = process.env): number {
	if (overrideMs !== undefined && Number.isFinite(overrideMs) && overrideMs >= 0) {
		return Math.min(Math.floor(overrideMs), MAX_PREFIX_STAGGER_MS);
	}
	const raw = env.NYCODE_WORKFLOW_PREFIX_STAGGER_MS ?? env.CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS;
	if (raw !== undefined && raw.trim().length > 0) {
		const parsed = Number.parseInt(raw.trim(), 10);
		if (Number.isFinite(parsed) && parsed >= 0) {
			return Math.min(parsed, MAX_PREFIX_STAGGER_MS);
		}
	}
	return DEFAULT_PREFIX_STAGGER_MS;
}

interface StaggerGroup {
	released: boolean;
	promise: Promise<void>;
	resolve: () => void;
	timer: ReturnType<typeof setTimeout> | undefined;
}

export interface StaggerAcquireResult {
	isLeader: boolean;
	waitedMs: number;
}

export class PrefixCacheStagger {
	private readonly staggerMs: number;
	private readonly groups = new Map<string, StaggerGroup>();

	constructor(staggerMs: number = resolvePrefixStaggerMs()) {
		const finiteMs = Number.isFinite(staggerMs) ? staggerMs : DEFAULT_PREFIX_STAGGER_MS;
		this.staggerMs = Math.max(0, Math.min(Math.floor(finiteMs), MAX_PREFIX_STAGGER_MS));
	}

	/**
	 * Acquire permission to dispatch an agent in `groupKey`.
	 * - The first caller in `groupKey` proceeds immediately as leader (`isLeader: true`).
	 * - Followers (`2..N`) wait until `notifyFirstStreamEvent(groupKey)` or `staggerMs` elapses.
	 */
	async acquire(groupKey: string, signal?: AbortSignal): Promise<StaggerAcquireResult> {
		if (this.staggerMs === 0) {
			const existing = this.groups.has(groupKey);
			if (!existing) {
				this.groups.set(groupKey, {
					released: true,
					promise: Promise.resolve(),
					resolve: () => {},
					timer: undefined,
				});
			}
			return { isLeader: !existing, waitedMs: 0 };
		}

		const existing = this.groups.get(groupKey);
		if (!existing) {
			let resolveGate: (() => void) | undefined;
			const promise = new Promise<void>((resolve) => {
				resolveGate = resolve;
			});
			const group: StaggerGroup = {
				released: false,
				promise,
				resolve: () => {
					if (group.released) return;
					group.released = true;
					if (group.timer !== undefined) {
						clearTimeout(group.timer);
						group.timer = undefined;
					}
					resolveGate?.();
				},
				timer: undefined,
			};
			group.timer = setTimeout(() => {
				group.resolve();
			}, this.staggerMs);
			group.timer.unref?.();
			this.groups.set(groupKey, group);
			return { isLeader: true, waitedMs: 0 };
		}

		if (existing.released) {
			return { isLeader: false, waitedMs: 0 };
		}

		const waitStart = Date.now();
		if (!signal) {
			await existing.promise;
			return { isLeader: false, waitedMs: Date.now() - waitStart };
		}
		if (signal.aborted) {
			throw signal.reason instanceof Error ? signal.reason : new Error("Workflow stagger aborted");
		}
		await new Promise<void>((resolve, reject) => {
			const onAbort = () => {
				reject(signal.reason instanceof Error ? signal.reason : new Error("Workflow stagger aborted"));
			};
			signal.addEventListener("abort", onAbort, { once: true });
			existing.promise.then(() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			});
		});
		return { isLeader: false, waitedMs: Date.now() - waitStart };
	}

	/** Release followers immediately when the leader's first stream event arrives. */
	notifyFirstStreamEvent(groupKey: string): void {
		const group = this.groups.get(groupKey);
		if (group) group.resolve();
	}

	/** Release and clean up all active stagger timers. */
	dispose(): void {
		for (const group of this.groups.values()) {
			group.resolve();
		}
		this.groups.clear();
	}
}
