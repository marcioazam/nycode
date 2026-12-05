import { describe, expect, it, vi } from "vitest";
import {
	type IdleCompactionClock,
	IdleCompactionController,
	type IdleCompactionHost,
} from "../../../../src/core/compaction/triggers/idle.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;

describe("IdleCompactionController timer bounds", () => {
	it("chains timers instead of overflowing 32-bit setTimeout delay when idleMinutes > 35791 (U01-CMP-006)", async () => {
		let now = 1_000_000;
		const scheduled: Array<{ id: number; delayMs: number; fn: () => void; cleared: boolean }> = [];
		let nextId = 1;
		const clock: IdleCompactionClock = {
			now: () => now,
			setTimeout: (fn, ms) => {
				const entry = { id: nextId++, delayMs: ms, fn, cleared: false };
				scheduled.push(entry);
				return entry as unknown as ReturnType<typeof setTimeout>;
			},
			clearTimeout: (timer) => {
				const entry = timer as unknown as { cleared: boolean };
				entry.cleared = true;
			},
		};
		const compact = vi.fn(async () => undefined);
		const host: IdleCompactionHost = {
			hasUI: true,
			isStreaming: () => false,
			isCompacting: () => false,
			hasPendingMessages: () => false,
			getContextTokens: () => 150_000,
			getEffectiveWindow: () => 200_000,
			getLeafId: () => "leaf-1",
			compact,
			getConfig: () => ({ enabled: true, idleMinutes: 40_000 }),
			env: {},
			clock,
		};

		const controller = new IdleCompactionController(host);
		controller.onAgentSettled();

		const totalDelayMs = 40_000 * 60_000;
		expect(controller.state.armed).toBe(true);
		expect(controller.state.scheduledAt).toBe(1_000_000 + totalDelayMs);
		const firstTimer = scheduled[0];
		expect(firstTimer).toBeDefined();
		if (!firstTimer) return;
		expect(firstTimer.delayMs).toBeLessThanOrEqual(MAX_TIMEOUT_MS);

		// First hop fires at MAX_TIMEOUT_MS: must chain a second hop rather than compacting early.
		now += firstTimer.delayMs;
		firstTimer.fn();
		await Promise.resolve();
		expect(compact).not.toHaveBeenCalled();
		expect(controller.state.armed).toBe(true);
		const secondTimer = scheduled[1];
		expect(secondTimer).toBeDefined();
		if (!secondTimer) return;
		expect(secondTimer.delayMs).toBe(totalDelayMs - MAX_TIMEOUT_MS);

		// Second hop reaches scheduledAt and runs idle compaction.
		now += secondTimer.delayMs;
		secondTimer.fn();
		await Promise.resolve();
		expect(compact).toHaveBeenCalledTimes(1);
		expect(controller.state.armed).toBe(false);
		expect(controller.state.scheduledAt).toBeUndefined();
	});
});
