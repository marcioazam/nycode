import { describe, expect, it, vi } from "vitest";
import { InMemorySessionStore } from "../../../../src/core/session/store/memory-store.ts";
import { DEFAULT_RETRY_DELAYS_MS, TranscriptMirrorBatcher } from "../../../../src/core/session/store/mirror-batcher.ts";
import type {
	SessionKey,
	SessionStore,
	SessionStoreEntry,
	SessionWritesLostEvent,
} from "../../../../src/core/session/store/types.ts";

function makeEntry(id: string, text = "msg"): SessionStoreEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-11-30T00:00:00.000Z",
		message: {
			role: "user",
			content: text,
			timestamp: 1_764_460_800_000,
		},
	};
}

describe("TranscriptMirrorBatcher", () => {
	const key: SessionKey = { projectKey: "proj", sessionId: "sess-1" };

	it("batches until maxBatchEntries (default 500) or explicit flush()", async () => {
		const store = new InMemorySessionStore();
		const appendSpy = vi.spyOn(store, "append");
		const batcher = new TranscriptMirrorBatcher({ store, flushMode: "batched" });

		for (let i = 0; i < 499; i++) {
			batcher.enqueue(key, [makeEntry(`e-${i}`)]);
		}
		expect(appendSpy).not.toHaveBeenCalled();
		expect(batcher.pendingCount(key)).toBe(499);

		// 500th entry triggers automatic batch flush.
		batcher.enqueue(key, [makeEntry("e-499")]);
		await batcher.flush(key);

		expect(appendSpy).toHaveBeenCalledTimes(1);
		expect(appendSpy.mock.calls[0][1]).toHaveLength(500);
		expect((await store.load(key))?.length).toBe(500);
	});

	it("flushes automatically when buffered size reaches 1 MiB (maxBatchBytes)", async () => {
		const store = new InMemorySessionStore();
		const appendSpy = vi.spyOn(store, "append");
		const batcher = new TranscriptMirrorBatcher({ store, flushMode: "batched" });

		const largeText = "x".repeat(400 * 1024);
		batcher.enqueue(key, [makeEntry("b1", largeText)]);
		batcher.enqueue(key, [makeEntry("b2", largeText)]);
		expect(appendSpy).not.toHaveBeenCalled();

		// 3rd ~400 KiB entry crosses 1 MiB threshold.
		batcher.enqueue(key, [makeEntry("b3", largeText)]);
		await batcher.flush();

		expect(appendSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
		const loaded = await store.load(key);
		expect(loaded?.map((e) => (e.type === "message" ? e.id : ""))).toEqual(["b1", "b2", "b3"]);
	});

	it("flushes immediately on every enqueue in eager mode", async () => {
		const store = new InMemorySessionStore();
		const appendSpy = vi.spyOn(store, "append");
		const batcher = new TranscriptMirrorBatcher({ store, flushMode: "eager" });

		batcher.enqueue(key, [makeEntry("e1")]);
		await vi.waitFor(() => expect(appendSpy).toHaveBeenCalledTimes(1));

		batcher.enqueue(key, [makeEntry("e2")]);
		await batcher.flush();

		expect(appendSpy).toHaveBeenCalledTimes(2);
		const loaded = await store.load(key);
		expect(loaded?.map((e) => (e.type === "message" ? e.id : ""))).toEqual(["e1", "e2"]);
	});

	it("retries 3 attempts with 200ms / 800ms backoff and succeeds on attempt 3", async () => {
		let attempts = 0;
		const recordedDelays: number[] = [];
		const backing = new InMemorySessionStore();
		const flakyStore: SessionStore = {
			append: async (k, entries) => {
				attempts++;
				if (attempts < 3) {
					throw new Error(`transient error ${attempts}`);
				}
				await backing.append(k, entries);
			},
			load: (k) => backing.load(k),
		};
		const lostEvents: SessionWritesLostEvent[] = [];
		const batcher = new TranscriptMirrorBatcher({
			store: flakyStore,
			sleep: async (ms) => {
				recordedDelays.push(ms);
			},
			onWritesLost: (event) => lostEvents.push(event),
		});

		batcher.enqueue(key, [makeEntry("ok-1")]);
		await batcher.flush();

		expect(attempts).toBe(3);
		expect(recordedDelays).toEqual([...DEFAULT_RETRY_DELAYS_MS]);
		expect(lostEvents).toHaveLength(0);
		expect((await backing.load(key))?.length).toBe(1);
	});

	it("emits session_writes_lost after 3 failed attempts", async () => {
		let attempts = 0;
		const recordedDelays: number[] = [];
		const failingStore: SessionStore = {
			append: async () => {
				attempts++;
				throw new Error("disk full");
			},
			load: async () => null,
		};
		const lostEvents: SessionWritesLostEvent[] = [];
		const batcher = new TranscriptMirrorBatcher({
			store: failingStore,
			sleep: async (ms) => {
				recordedDelays.push(ms);
			},
			now: () => 1_764_460_999_000,
			onWritesLost: (event) => lostEvents.push(event),
		});

		batcher.enqueue(key, [makeEntry("lost-1"), makeEntry("lost-2")]);
		await batcher.flush();

		expect(attempts).toBe(3);
		expect(recordedDelays).toEqual([200, 800]);
		expect(lostEvents).toEqual([
			{
				type: "session_writes_lost",
				key,
				droppedCount: 2,
				error: "disk full",
				timestamp: 1_764_460_999_000,
			},
		]);
	});

	it("does NOT retry after an attempt timeout and emits session_writes_lost", async () => {
		let attempts = 0;
		const sleepSpy = vi.fn(async () => {});
		const hangingStore: SessionStore = {
			append: () => {
				attempts++;
				return new Promise(() => {
					// intentionally never settles
				});
			},
			load: async () => null,
		};
		const lostEvents: SessionWritesLostEvent[] = [];
		const batcher = new TranscriptMirrorBatcher({
			store: hangingStore,
			attemptTimeoutMs: 30,
			sleep: sleepSpy,
			onWritesLost: (event) => lostEvents.push(event),
		});

		batcher.enqueue(key, [makeEntry("slow-1")]);
		await batcher.flush();

		expect(attempts).toBe(1);
		expect(sleepSpy).not.toHaveBeenCalled();
		expect(lostEvents).toHaveLength(1);
		expect(lostEvents[0].droppedCount).toBe(1);
		expect(lostEvents[0].error).toMatch(/timed out after 30ms/);
	});

	it("preserves strict per-key FIFO order under concurrent enqueues", async () => {
		const writtenIds: string[] = [];
		let inFlight = 0;
		let maxConcurrent = 0;
		const slowStore: SessionStore = {
			append: async (_k, entries) => {
				inFlight++;
				maxConcurrent = Math.max(maxConcurrent, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 10));
				for (const entry of entries) {
					if (entry.type === "message") writtenIds.push(entry.id);
				}
				inFlight--;
			},
			load: async () => null,
		};
		const batcher = new TranscriptMirrorBatcher({
			store: slowStore,
			flushMode: "eager",
			maxBatchEntries: 1,
		});

		for (let i = 0; i < 6; i++) {
			batcher.enqueue(key, [makeEntry(`fifo-${i}`)]);
		}
		await batcher.flush();

		expect(maxConcurrent).toBe(1);
		expect(writtenIds).toEqual(["fifo-0", "fifo-1", "fifo-2", "fifo-3", "fifo-4", "fifo-5"]);
	});
});
