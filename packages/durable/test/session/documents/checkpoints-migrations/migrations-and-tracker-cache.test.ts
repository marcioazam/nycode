// Session document migrations and the tracker cache across definition versions.

import { defineDoc, type JsonObject } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import {
	context,
	documentChanges,
	documentValues,
	flush,
	onValue,
	openTestSession,
} from "../../../support/session-support.ts";
import { documentWrites } from "./checkpoints-migrations-test-support.ts";

describe("Session document migrations", () => {
	it("migrates read-only once per cold load, copies the callback result, and writes nothing", async () => {
		type Current = { count: number; labels: string[] };
		const Old = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.read-only",
			version: 1,
			scope: "session",
			initial: () => ({ count: 2 }),
		});
		let calls = 0;
		let retained: Current | undefined;
		const Current = defineDoc<Current>({
			checkpointWhen: () => false,
			kind: "migration.read-only",
			version: 3,
			scope: "session",
			initial: () => ({ count: 0, labels: [] }),
			migrate: (value, fromVersion) => {
				expect(fromVersion).toBe(1);
				calls++;
				retained = { count: value.count as number, labels: ["migrated"] };
				return retained;
			},
		});
		const { session, storage } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		await session.unloadDocuments();
		const commits = storage.commits.length;

		const first = (await session.snapshot(Current, context))!;
		expect(await session.snapshot(Current, context)).toBe(first);
		expect(calls).toBe(1);
		expect(storage.commits).toHaveLength(commits);
		retained!.count = 99;
		retained!.labels.push("mutated");
		expect(first).toEqual({ count: 2, labels: ["migrated"] });

		await session.unloadDocuments();
		const second = (await session.snapshot(Current, context))!;
		expect(second).not.toBe(first);
		expect(second).toEqual(first);
		expect(calls).toBe(2);
		expect(storage.commits).toHaveLength(commits);
	});

	it("writes the required base on the first successful transaction, then writes deltas", async () => {
		const Old = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.transition",
			version: 1,
			scope: "session",
			initial: () => ({ count: 4 }),
		});
		let checkpoints = 0;
		const Current = defineDoc<{ count: number }>({
			kind: "migration.transition",
			version: 3,
			scope: "session",
			initial: () => ({ count: 0 }),
			migrate: (value, fromVersion) => ({ count: (value.count as number) + fromVersion - 1 }),
			checkpointWhen: () => {
				checkpoints++;
				return false;
			},
		});
		const { session, storage, publications } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		await session.unloadDocuments();
		// An observer of the older shape.
		const watch = (await session.watchDoc(Old, context))!;
		const frames: unknown[] = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				frames.push({ value, ops });
			}),
		);
		expect(await session.snapshot(Current, context)).toEqual({ count: 4 });
		const snapshot = await session.snapshot(Current, context);
		// An observer of the new shape: the migration changes nothing it sees.
		const current = (await session.watchDoc(Current, context))!;
		const currentFrames: unknown[] = [];
		current.start(
			onValue(async ({ value }) => {
				currentFrames.push(value);
			}),
		);

		await session.commit((tx) => tx.doc(Current).then(() => undefined), context);
		await flush();
		expect(storage.commits.at(-1)![0]).toMatchObject({
			type: "document.change",
			content: { kind: "base", version: 3, value: { count: 4 } },
		});
		expect(checkpoints).toBe(0);
		// The migration-only base is published, so the older-shape watch receives the new value as a root replacement.
		expect(documentChanges(publications.at(-1)!)).toMatchObject([{ version: 3, value: { count: 4 }, ops: [] }]);
		expect(frames).toEqual([{ value: { count: 4 }, ops: [["r", { count: 4 }]] }]);
		expect(currentFrames).toEqual([]);
		await watch.stop();
		await current.stop();
		expect(await session.snapshot(Current, context)).toBe(snapshot);

		await session.commit(async (tx) => {
			(await tx.doc(Current)).count = 7;
		}, context);
		expect(storage.commits.at(-1)![0]).toMatchObject({
			type: "document.change",
			content: { kind: "delta", version: 3 },
		});
		expect(checkpoints).toBe(1);
		await session.unloadDocuments();
		expect(await session.snapshot(Current, context)).toEqual({ count: 7 });
	});

	it("rolls migration and edits back with the callback, then coalesces later edits into one base", async () => {
		const Old = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.rollback",
			version: 1,
			scope: "session",
			initial: () => ({ count: 1 }),
		});
		let migrations = 0;
		const Current = defineDoc<{ count: number; migrated: boolean }>({
			checkpointWhen: () => false,
			kind: "migration.rollback",
			version: 2,
			scope: "session",
			initial: () => ({ count: 0, migrated: false }),
			migrate: (value) => {
				migrations++;
				return { count: value.count as number, migrated: true };
			},
		});
		const { session, storage, publications } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		await session.unloadDocuments();
		const commits = storage.commits.length;

		await expect(
			session.commit(async (tx) => {
				(await tx.doc(Current)).count = 8;
				throw new Error("rollback");
			}, context),
		).rejects.toThrow("rollback");
		expect(storage.commits).toHaveLength(commits);
		expect(await session.snapshot(Current, context)).toEqual({ count: 1, migrated: true });
		expect(migrations).toBe(1);

		await session.commit(async (tx) => {
			const value = await tx.doc(Current);
			value.count = 9;
			value.migrated = false;
		}, context);
		expect(documentWrites(storage.commits.at(-1)!)).toEqual([
			expect.objectContaining({
				type: "document.change",
				content: { kind: "base", version: 2, value: { count: 9, migrated: false } },
			}),
		]);
		await flush();
		const published = documentValues(publications.at(-1)!)[0]!;
		const admitted = storage.admittedCommits.at(-1)![0]!;
		if (admitted.type !== "document.change" || admitted.content.kind !== "base") {
			throw new Error("Expected migration base");
		}
		expect(published.value).toBe(await session.snapshot(Current, context));
		expect(published.value).toBe(admitted.content.value);
		expect(published.ops.length).toBeGreaterThan(0);
		expect(migrations).toBe(1);
	});

	it("strict-checks migration results before tracker ownership and remains usable after rejection", async () => {
		const Old = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.invalid",
			version: 1,
			scope: "session",
			initial: () => ({ count: 1 }),
		});
		const Invalid = defineDoc<JsonObject>({
			checkpointWhen: () => false,
			kind: "migration.invalid",
			version: 2,
			scope: "session",
			initial: () => ({}),
			migrate: () => ({ invalid: new Date() }) as unknown as JsonObject,
		});
		const Other = defineDoc<{ ok: boolean }>({
			checkpointWhen: () => false,
			kind: "migration.invalid.other",
			version: 1,
			scope: "session",
			initial: () => ({ ok: true }),
		});
		const { session, storage } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		await session.unloadDocuments();
		const commits = storage.commits.length;
		await expect(session.snapshot(Invalid, context)).rejects.toThrow("strict JSON");
		await expect(session.commit((tx) => tx.doc(Invalid).then(() => undefined), context)).rejects.toThrow(
			"strict JSON",
		);
		expect(storage.commits).toHaveLength(commits);
		await session.commit((tx) => tx.doc(Other).then(() => undefined), context);
		expect(await session.snapshot(Other, context)).toEqual({ ok: true });
	});

	it("rejects newer stored versions and older versions without migration for snapshots and transactions", async () => {
		const V2 = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.compatibility",
			version: 2,
			scope: "session",
			initial: () => ({ count: 2 }),
		});
		const V1 = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.compatibility",
			version: 1,
			scope: "session",
			initial: () => ({ count: 1 }),
		});
		const V3WithoutMigration = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.compatibility",
			version: 3,
			scope: "session",
			initial: () => ({ count: 3 }),
		});
		const { session, storage } = openTestSession();
		await session.commit((tx) => tx.doc(V2).then(() => undefined), context);
		await session.unloadDocuments();
		const commits = storage.commits.length;

		await expect(session.snapshot(V1, context)).rejects.toThrow("newer version 2 than 1");
		await expect(session.commit((tx) => tx.doc(V1).then(() => undefined), context)).rejects.toThrow(
			"newer version 2 than 1",
		);
		await expect(session.snapshot(V3WithoutMigration, context)).rejects.toThrow("requires migration from version 2");
		await expect(session.commit((tx) => tx.doc(V3WithoutMigration).then(() => undefined), context)).rejects.toThrow(
			"requires migration from version 2",
		);
		expect(storage.commits).toHaveLength(commits);
	});

	it("persists a required migration base before retirement without consulting the checkpoint predicate", async () => {
		const Old = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.retire",
			version: 1,
			scope: "session",
			initial: () => ({ count: 1 }),
		});
		const Current = defineDoc<{ count: number }>({
			kind: "migration.retire",
			version: 2,
			scope: "session",
			initial: () => ({ count: 0 }),
			migrate: (value) => ({ count: value.count as number }),
			checkpointWhen: () => {
				throw new Error("must not run");
			},
		});
		const { session, storage } = openTestSession();
		await session.commit((tx) => tx.doc(Old).then(() => undefined), context);
		await session.unloadDocuments();
		await session.commit(async (tx) => {
			await tx.doc(Current);
			await tx.retireDoc(Current);
		}, context);
		expect(documentWrites(storage.commits.at(-1)!)).toEqual([
			expect.objectContaining({
				type: "document.change",
				content: { kind: "base", version: 2, value: { count: 1 } },
			}),
			expect.objectContaining({ type: "document.retire" }),
		]);
	});

	it("leaves unaccessed older documents and unavailable definitions untouched", async () => {
		const FirstV1 = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.lazy.first",
			version: 1,
			scope: "session",
			initial: () => ({ count: 1 }),
		});
		const SecondV1 = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.lazy.second",
			version: 1,
			scope: "session",
			initial: () => ({ count: 2 }),
		});
		let secondMigrations = 0;
		const FirstV2 = defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.lazy.first",
			version: 2,
			scope: "session",
			initial: () => ({ count: 0 }),
			migrate: (value) => ({ count: value.count as number }),
		});
		defineDoc<{ count: number }>({
			checkpointWhen: () => false,
			kind: "migration.lazy.second",
			version: 2,
			scope: "session",
			initial: () => ({ count: 0 }),
			migrate: (value) => {
				secondMigrations++;
				return { count: value.count as number };
			},
		});
		const { session, storage } = openTestSession();
		await session.commit(async (tx) => {
			await tx.doc(FirstV1);
			await tx.doc(SecondV1);
		}, context);
		await session.unloadDocuments();
		const commits = storage.commits.length;
		expect(await session.snapshot(FirstV2, context)).toEqual({ count: 1 });
		expect(storage.commits).toHaveLength(commits);
		expect(secondMigrations).toBe(0);
		const secondRecord = await storage.findDocument(
			{ kind: "migration.lazy.second", scope: { kind: "session" } },
			"current",
			context,
		);
		expect((await storage.document(secondRecord!.id, "current", context))!.version).toBe(1);
	});
});

describe("Session tracker cache across definition versions", () => {
	type V1 = { name: string };
	type V2 = { names: string[] };
	const V1Doc = defineDoc<V1>({
		checkpointWhen: () => false,
		kind: "cache.versioned",
		version: 1,
		scope: "session",
		initial: () => ({ name: "first" }),
	});
	const V2Doc = defineDoc<V2>({
		checkpointWhen: () => false,
		kind: "cache.versioned",
		version: 2,
		scope: "session",
		initial: () => ({ names: [] }),
		migrate: (value) => ({ names: [value.name as string] }),
	});

	it("migrates a document cached by an older token without unloading", async () => {
		const { session, storage } = openTestSession();
		await session.commit((tx) => tx.doc(V1Doc), context);
		expect(await session.snapshot(V1Doc, context)).toEqual({ name: "first" });

		// Reloaded extension code accesses the still-cached document with a newer token.
		expect(await session.snapshot(V2Doc, context)).toEqual({ names: ["first"] });
		await session.commit(async (tx) => {
			(await tx.doc(V2Doc)).names.push("second");
		}, context);
		const write = documentWrites(storage.commits.at(-1)!)[0]!;
		expect(write).toMatchObject({
			type: "document.change",
			content: { version: 2, kind: "base", value: { names: ["first", "second"] } },
		});
		await expect(session.snapshot(V1Doc, context)).rejects.toThrow("newer version 2");
	});

	it("sends observers of an older shape a root replacement after a newer token writes", async () => {
		const { session } = openTestSession();
		await session.commit((tx) => tx.doc(V1Doc), context);
		const watch = (await session.watchDoc(V1Doc, context))!;
		const frames: (readonly unknown[])[] = [];
		const delivered = new Promise<void>((resolve) => {
			watch.start(
				onValue(async ({ ops }) => {
					frames.push(ops);
					resolve();
				}),
			);
		});
		await session.commit(async (tx) => {
			(await tx.doc(V2Doc)).names.push("second");
		}, context);
		await delivered;
		expect(watch.value).toEqual({ names: ["first", "second"] });
		expect(frames).toEqual([[["r", { names: ["first", "second"] }]]]);
		await watch.stop();
	});

	it("serves an older token from Storage after a newer token migrated only in memory", async () => {
		const { session } = openTestSession();
		await session.commit((tx) => tx.doc(V1Doc), context);
		await session.unloadDocuments();
		expect(await session.snapshot(V2Doc, context)).toEqual({ names: ["first"] });
		expect(await session.snapshot(V1Doc, context)).toEqual({ name: "first" });
		await session.commit(async (tx) => {
			(await tx.doc(V1Doc)).name = "renamed";
		}, context);
		expect(await session.snapshot(V2Doc, context)).toEqual({ names: ["renamed"] });
	});
});
