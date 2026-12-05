// Session document watches: close, start and stop, cancellation, failures, migrations, replay, recreations, retention.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Context } from "@nycode/chord/context";
import { withCancel } from "@nycode/chord/context";
import { applyImmutable } from "@nycode/chord/delta";
import type { WatchCall } from "@nycode/chord/watch";
import { type DocumentWatch, defineDoc, defineDocFamily, MemoryStorage } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { SessionImpl } from "../../../../src/session/session.ts";
import { context, createConversation, flush, onValue, openTestSession } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import { createState, type State, StateDoc } from "./watches-test-support.ts";

describe("Session document watches", () => {
	it("Session close discards retirement buffered before start", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const baseline = watch.value;
		await session.commit((tx) => tx.retireDoc(StateDoc), context);
		await session.close(context);
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(watch.value).toBe(baseline);
		expect(() => watch.start(async () => undefined)).toThrow("stopped");
	});

	it("Session close discards retirement behind an in-flight callback", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const entered = deferred();
		const release = deferred();
		const values: number[] = [];
		watch.start(
			onValue(async ({ value }) => {
				values.push(value.value);
				entered.resolve();
				await release.promise;
			}),
		);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await entered.promise;
		await session.commit((tx) => tx.retireDoc(StateDoc), context);
		await session.close(context);
		expect(await watch.closed).toEqual({ kind: "ended" });
		release.resolve();
		await flush();
		expect(values).toEqual([1]);
	});

	it("supports idempotent stop and rejects repeated or late start", async () => {
		const { session } = await createState();
		const started = (await session.watchDoc(StateDoc, context))!;
		started.start(async () => undefined);
		expect(() => started.start(async () => undefined)).toThrow("already started");
		const first = started.stop();
		const second = started.stop();
		expect(second).toBe(first);
		expect(await first).toEqual({ kind: "stopped" });

		const stopped = (await session.watchDoc(StateDoc, context))!;
		await stopped.stop();
		expect(() => stopped.start(async () => undefined)).toThrow("stopped");
	});

	it("cancels acquisition without leaking a registered watch", async () => {
		const { session, storage } = await createState();
		await session.unloadDocuments();
		const gate = storage.holdFindDocument();
		const child = withCancel(context);
		const acquisition = session.watchDoc(StateDoc, child.context);
		await gate.entered;
		child.cancel(new Error("cancel acquisition"));
		gate.release();
		await expect(acquisition).rejects.toThrow("cancel acquisition");
		await session.close(context);
	});

	it("cancels future delivery without aborting an in-flight callback", async () => {
		const { session } = await createState();
		const child = withCancel(context);
		const watch = (await session.watchDoc(StateDoc, child.context))!;
		const entered = deferred();
		const release = deferred();
		let deliveryContext: Context | undefined;
		watch.start(async (_change, delivered) => {
			deliveryContext = delivered;
			entered.resolve();
			await release.promise;
		});
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await entered.promise;
		child.cancel();
		expect(await watch.closed).toEqual({ kind: "aborted" });
		expect(deliveryContext!.abortSignal).toBeUndefined();
		release.resolve();
	});

	it("Session close stops future delivery without joining an in-flight callback", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const entered = deferred();
		const release = deferred();
		let deliveryContext: Context | undefined;
		watch.start(async (_change, delivered) => {
			deliveryContext = delivered;
			entered.resolve();
			await release.promise;
		});
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await entered.promise;
		await session.close(context);
		expect(deliveryContext!.abortSignal).toBeUndefined();
		expect(await watch.closed).toEqual({ kind: "ended" });
		release.resolve();
	});

	it("settles listener failure on only the affected watch", async () => {
		const { session } = await createState();
		const failed = (await session.watchDoc(StateDoc, context))!;
		const healthy = (await session.watchDoc(StateDoc, context))!;
		failed.start(async () => {
			throw new Error("listener failed");
		});
		let healthyCalls = 0;
		healthy.start(async () => {
			healthyCalls++;
		});
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		const end = await failed.closed;
		expect(end.kind).toBe("listener_error");
		if (end.kind === "listener_error") expect(end.error.message).toBe("listener failed");
		await flush();
		expect(healthyCalls).toBe(1);
		await healthy.stop();
	});

	it("hydrates migration without writing and observes the later exact edit", async () => {
		const Old = defineDoc<{ value: number }>({
			checkpointWhen: () => false,
			kind: "watch.migration",
			version: 1,
			scope: "session",
			initial: () => ({ value: 3 }),
		});
		const Current = defineDoc<{ value: number; migrated: boolean }>({
			checkpointWhen: () => false,
			kind: "watch.migration",
			version: 2,
			scope: "session",
			initial: () => ({ value: 0, migrated: false }),
			migrate: (value) => ({ value: value.value as number, migrated: true }),
		});
		const { session, storage } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		await session.unloadDocuments();
		const commits = storage.commits.length;
		const watch = (await session.watchDoc(Current, context))!;
		expect(watch.value).toEqual({ value: 3, migrated: true });
		expect(storage.commits).toHaveLength(commits);
		const values: number[] = [];
		watch.start(
			onValue(async ({ value }) => {
				values.push(value.value);
			}),
		);
		await session.commit((tx) => tx.doc(Current).then(() => undefined), context);
		await flush();
		expect(values).toEqual([]);
		await session.commit(async (tx) => {
			(await tx.doc(Current)).value = 4;
		}, context);
		await flush();
		expect(values).toEqual([4]);
		await watch.stop();
	});

	it("can replay every delivered exact operation batch from the acquisition revision", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		let replica: Readonly<State> = watch.value;
		watch.start(
			onValue(async ({ value, ops }) => {
				replica = applyImmutable(replica, ops);
				expect(replica).toEqual(value);
			}),
		);
		await session.commit(async (tx) => {
			const state = await tx.doc(StateDoc);
			state.value = 3;
			state.items.splice(0, 1);
		}, context);
		await flush();
		expect(replica).toEqual(watch.value);
		await watch.stop();
	});

	it("continues after the tracker cache unloads", async () => {
		const { session, storage } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const baseline = watch.value;
		const reads = storage.documentReadCount;
		await session.unloadDocuments();
		const reloaded = await session.snapshot(StateDoc, context);
		expect(reloaded).toEqual(baseline);
		expect(reloaded).not.toBe(baseline);
		expect(storage.documentReadCount).toBeGreaterThan(reads);
		watch.start(async () => undefined);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 7;
		}, context);
		await flush();
		expect(watch.value.value).toBe(7);
		await watch.stop();
	});

	it("ignores the same kind in another conversation and under another family key", async () => {
		const Notes = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "watch.scoped-notes",
			version: 1,
			scope: "conversation",
			history: "latest",
			fork: "initial",
			initial: () => ({ text: "" }),
		});
		const Members = defineDocFamily<{ text: string }, null>({
			checkpointWhen: () => false,
			kind: "watch.members",
			version: 1,
			family: true,
			scope: "session",
			initial: () => ({ text: "" }),
		});
		const { session } = openTestSession();
		const watched = await createConversation(session);
		const other = await createConversation(session);
		await session.commit(async (tx) => {
			(await tx.doc(Notes, watched)).text = "a";
			(await tx.doc(Members, "watched", null)).text = "a";
		}, context);
		const notes = (await session.watchDoc(Notes, watched, context))!;
		const member = (await session.watchDoc(Members, "watched", context))!;
		const changes: WatchCall<Readonly<{ text: string }>>[] = [];
		notes.start(async (change) => {
			changes.push(change);
		});
		member.start(async (change) => {
			changes.push(change);
		});
		// The same kinds at other addresses: created, changed, retired, and created again.
		await session.commit(async (tx) => {
			(await tx.doc(Notes, other)).text = "other";
			(await tx.doc(Members, "other", null)).text = "other";
		}, context);
		await session.commit(async (tx) => {
			await tx.retireDoc(Notes, other);
			await tx.retireDoc(Members, "other");
		}, context);
		await session.commit(async (tx) => {
			(await tx.doc(Notes, other)).text = "again";
			(await tx.doc(Members, "other", null)).text = "again";
		}, context);
		await flush();
		expect(changes).toEqual([]);
		expect(session.documentCacheSizes.attached).toBe(2);
		await notes.stop();
		await member.stop();
		await session.close(context);
	});

	it("takes the version of a recreation written by a newer definition, then its ops", async () => {
		const Old = defineDoc<{ value: number }>({
			checkpointWhen: () => false,
			kind: "watch.recreated-version",
			version: 1,
			scope: "session",
			initial: () => ({ value: 1 }),
		});
		const Current = defineDoc<{ value: number; migrated: boolean }>({
			checkpointWhen: () => false,
			kind: "watch.recreated-version",
			version: 2,
			scope: "session",
			initial: () => ({ value: 0, migrated: false }),
			migrate: (value) => ({ value: value.value as number, migrated: true }),
		});
		const { session } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		const watch = (await session.watchDoc(Old, context))!;
		const changes: WatchCall<unknown>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await session.commit(async (tx) => {
			await tx.retireDoc(Current);
			(await tx.doc(Current)).value = 5;
		}, context);
		await flush();
		await session.commit(async (tx) => {
			(await tx.doc(Current)).value = 6;
		}, context);
		await flush();
		expect(changes).toEqual([
			{
				kind: "value",
				value: { value: 5, migrated: false },
				ops: [["r", { value: 5, migrated: false }]],
				retired: true,
			},
			{ kind: "value", value: { value: 6, migrated: false }, ops: [["s", ["value"], 6]], retired: false },
		]);
		await watch.stop();
		await session.close(context);
	});

	it("keeps no earlier incarnation alive after a retirement and a recreation, while it goes on", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as () => void;
		const collect = async (): Promise<void> => {
			for (let round = 0; round < 5; round++) {
				await new Promise((resolve) => setTimeout(resolve, 0));
				gc();
			}
		};
		/** Watch the document, retire and recreate it, and deliver the new value; `drop` then unloads the cache. */
		const follow = async (session: SessionImpl, drop: boolean) => {
			await session.commit(async (tx) => {
				(await tx.doc(StateDoc)).retained = { label: "first incarnation" };
			}, context);
			const watch = (await session.watchDoc(StateDoc, context))!;
			const first = new WeakRef(watch.value.retained);
			watch.start(async () => {});
			await session.commit(async (tx) => {
				await tx.retireDoc(StateDoc);
				(await tx.doc(StateDoc)).value = 2;
			}, context);
			await flush();
			if (drop) await session.unloadDocuments();
			return { watch, first };
		};
		// Retention 0 evicts the retired incarnation at once; the default keeps the cache until it is unloaded.
		for (const [session, drop] of [
			[new SessionImpl(new MemoryStorage(), Date.now, () => 0), false],
			[new SessionImpl(new MemoryStorage(), Date.now, () => 600_000), true],
		] as const) {
			const { watch, first } = await follow(session, drop);
			await collect();
			expect(watch.value.value).toBe(2);
			expect(watch.value.retained).toEqual({ label: "stable" });
			expect(first.deref()).toBeUndefined();
			await watch.stop();
			await session.close(context);
		}
	});

	it("keeps a watch of a retired conversation document until it is stopped, then nothing of it", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as () => void;
		const collect = async (): Promise<void> => {
			for (let round = 0; round < 5; round++) {
				await new Promise((resolve) => setTimeout(resolve, 0));
				gc();
			}
		};
		const Notes = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "watch.notes",
			version: 1,
			scope: "conversation",
			history: "latest",
			fork: "initial",
			initial: () => ({ text: "" }),
		});
		const { session } = openTestSession();
		const conversationId = await createConversation(session);
		/** A started watch of a document that is then retired; `stop` says whether to stop it before returning. */
		const acquire = async (stop: boolean) => {
			await session.commit(async (tx) => {
				(await tx.doc(Notes, conversationId)).text = "kept";
			}, context);
			const watch = (await session.watchDoc(Notes, conversationId, context))!;
			const listener = async (): Promise<void> => {};
			watch.start(listener);
			await session.commit((tx) => tx.retireDoc(Notes, conversationId), context);
			await flush();
			if (stop) await watch.stop();
			return { watch: new WeakRef(watch), listener: new WeakRef(listener) };
		};
		// A watch follows its address, so a forgotten one stays until it is stopped or the Session ends.
		const forgotten = await acquire(false);
		await collect();
		expect(forgotten.watch.deref()).toBeDefined();
		await forgotten.watch.deref()!.stop();

		const stopped = await acquire(true);
		await collect();
		expect(stopped.watch.deref()).toBeUndefined();
		expect(stopped.listener.deref()).toBeUndefined();
		await session.close(context);
	});

	it("retains neither its Session nor its listener once stopped, while still referenced", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as () => void;
		const collect = async (): Promise<void> => {
			for (let round = 0; round < 5; round++) {
				await new Promise((resolve) => setTimeout(resolve, 0));
				gc();
			}
		};
		/** A watch of a Session nothing else references; `stop` says whether to stop it before returning. */
		const acquire = async (stop: boolean) => {
			// No eviction timer, so nothing but the watch can keep the Session alive.
			const session = new SessionImpl(
				new MemoryStorage(),
				Date.now,
				() => Number.POSITIVE_INFINITY,
				() => () => {},
			);
			await session.commit((tx) => tx.doc(StateDoc).then(() => undefined), context);
			const watch: DocumentWatch<State> = (await session.watchDoc(StateDoc, context))!;
			const listener = async (): Promise<void> => {};
			watch.start(listener);
			await session.commit(async (tx) => {
				(await tx.doc(StateDoc)).value = 1;
			}, context);
			await flush();
			if (stop) await watch.stop();
			return { watch, session: new WeakRef(session), listener: new WeakRef(listener) };
		};

		// Control: a running watch keeps its Session, so the collection below is real.
		const running = await acquire(false);
		await collect();
		expect(running.session.deref()).toBeDefined();
		await running.watch.stop();

		const stopped = await acquire(true);
		await collect();
		expect(stopped.session.deref()).toBeUndefined();
		expect(stopped.listener.deref()).toBeUndefined();
		// What it delivered last stays readable.
		expect(stopped.watch.value.value).toBe(1);
		expect(await stopped.watch.closed).toEqual({ kind: "stopped" });
	});
});
