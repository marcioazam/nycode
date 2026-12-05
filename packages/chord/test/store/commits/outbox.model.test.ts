// Model-based test of the outbox: generated sequences of commits, trims, reads and reopens run against a file store
// and an in-memory model (floor, lastSeq); every step must agree, and a failure shrinks to the shortest sequence.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { openNodeSqliteDatabase } from "../../../src/sqlite/node.ts";
import { sqliteBackend } from "../../../src/store/backend.ts";
import { createDocument } from "../../../src/store/engine.ts";
import { type ChordStore, openStore } from "../../../src/store/store.ts";
import { rejection } from "../../support/observation.ts";

const ADDRESS = { namespace: "chord", owner: "app.store", kind: "notes", key: "" };
const BASE = { version: 1, fingerprint: "0000000000000000", value: { n: 0 } };
const OPEN = { admit: () => true, adopt: () => {} };

type Model = { lastSeq: number; floor: number; keys: number };
type Real = { store: ChordStore; reopen: () => Promise<void> };
type Command = fc.AsyncCommand<Model, Real>;

class Commit implements Command {
	check = () => true;
	async run(m: Model, r: Real) {
		const key = `k${m.keys++}`;
		await r.store.commit([createDocument({ ...ADDRESS, key }, BASE, JSON.stringify(BASE.value))], OPEN, context);
		m.lastSeq++;
		expect(r.store.lastSeq).toBe(m.lastSeq);
	}
	toString = () => "commit";
}

class Trim implements Command {
	readonly delta: number;
	constructor(delta: number) {
		this.delta = delta;
	}
	check = () => true;
	async run(m: Model, r: Real) {
		// delta spans below the floor (no-op), inside floor..lastSeq and past lastSeq (refused).
		const through = m.floor + this.delta;
		if (through > m.lastSeq) {
			expect(await rejection(r.store.outbox!.trim(through, context))).toMatchObject({
				code: "invalid",
				reason: "args",
			});
		} else {
			await r.store.outbox!.trim(through, context);
			m.floor = Math.max(m.floor, through);
		}
		expect(r.store.outbox!.floor).toBe(m.floor);
	}
	toString = () => `trim(floor${this.delta >= 0 ? "+" : ""}${this.delta})`;
}

class Read implements Command {
	readonly delta: number;
	readonly limit: number;
	constructor(delta: number, limit: number) {
		this.delta = delta;
		this.limit = limit;
	}
	check = () => true;
	async run(m: Model, r: Real) {
		const after = m.floor + this.delta;
		if (after < m.floor || after > m.lastSeq) {
			expect(await rejection(r.store.outbox!.read(after, this.limit, context))).toMatchObject({
				code: "invalid",
				reason: "args",
			});
			return;
		}
		const seqs = (await r.store.outbox!.read(after, this.limit, context)).map(({ seq }) => seq);
		const end = Math.min(m.lastSeq, after + this.limit);
		expect(seqs).toEqual(Array.from({ length: end - after }, (_, i) => after + 1 + i));
	}
	toString = () => `read(floor${this.delta >= 0 ? "+" : ""}${this.delta}, ${this.limit})`;
}

class Reopen implements Command {
	check = () => true;
	async run(m: Model, r: Real) {
		await r.reopen();
		expect(r.store.lastSeq).toBe(m.lastSeq);
		expect(r.store.outbox!.floor).toBe(m.floor);
	}
	toString = () => "reopen";
}

const commands = [
	fc.constant(new Commit()),
	fc.integer({ min: -2, max: 6 }).map((d) => new Trim(d)),
	fc.tuple(fc.integer({ min: -1, max: 6 }), fc.integer({ min: 1, max: 4 })).map(([d, l]) => new Read(d, l)),
	fc.constant(new Reopen()),
];

describe("the outbox against its model", () => {
	it("agrees with { floor, lastSeq } on every generated sequence of commits, trims, reads and reopens", async () => {
		await fc.assert(
			fc.asyncProperty(fc.commands(commands, { maxCommands: 25 }), async (cmds) => {
				const directory = await mkdtemp(join(tmpdir(), "chord-outbox-model-"));
				const path = join(directory, "store.sqlite");
				const open = async () =>
					(await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context, {
						outbox: true,
					})) as ChordStore;
				const real: Real = {
					store: await open(),
					reopen: async () => {
						await real.store.close(context);
						real.store = await open();
					},
				};
				try {
					await fc.asyncModelRun(() => ({ model: { lastSeq: 0, floor: 0, keys: 0 }, real }), cmds);
				} finally {
					await real.store.close(context);
					await rm(directory, { recursive: true, force: true });
				}
			}),
			{ seed: 20261204, numRuns: 60 },
		);
	});
});
