// Persisted jobs across versions: incompatible state, no state, versions resolved by a reload.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { defineJob } from "../../../../src/jobs/index.ts";
import { delivered } from "../../../support/observation.ts";
import {
	Import,
	type ImportOutcome,
	ImportReshaped,
	ImportV2,
	importOptions,
	opened,
	record,
	Store,
	sleepMs,
	stored,
	storeFile,
} from "./persisted-test-support.ts";

describe("versions", () => {
	it.each([
		["another version", ImportV2],
		["the same version with another fingerprint", ImportReshaped],
	])("a run stored by %s is blocked (version): kept as stored, never run, listed blocked", async (_, declared) => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		let runs = 0;
		jobs = await opened(
			await open(),
			async () => {
				runs++;
				return { count: 1 };
			},
			undefined,
			declared,
		);
		await delivered();
		expect(runs).toBe(0);
		expect(jobs.imports.running.value).toEqual([{ id: run.id, version: 1, phase: "blocked", reason: "version" }]);
		// Kept as stored: the crash is not counted, slice 7 maps or resolves it.
		expect(await record(jobs.store, run.id)).toMatchObject({ version: 1, phase: "running", restarts: 0 });
		await jobs.close();
	});
});

describe("versions with incompatible state (review regression)", () => {
	it("a run of another version is blocked before its state is decoded: no migration, no activation failure", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		const changed = defineDocument("import.progress", {
			schema: obj({ done: str() }),
			version: 2,
			initial: () => ({ done: "new" }),
			persist: true,
			checkpointWhen: () => false,
			migrate: () => {
				throw new Error("must not migrate an unsupported run");
			},
		});
		const declared = defineJob("notes.import", { ...importOptions(), version: 2, state: changed });
		// The declaration's state type differs from `Import`'s: this host only lists the blocked run.
		jobs = await opened(await open(), async () => ({ count: 0 }), undefined, declared as unknown as typeof Import);
		expect(jobs.errors).toEqual([]);
		expect(jobs.imports.running.value).toEqual([{ id: run.id, version: 1, phase: "blocked", reason: "version" }]);
		// An abort drops it: its record and its undecoded state document are retired.
		expect(await jobs.imports.abort(run.id, context)).toBe("marked");
		expect(await stored(jobs.store, "chord.jobs")).toEqual([]);
		expect(await stored(jobs.store, "chord.job-states")).toEqual([]);
		await jobs.close();
	});
});

describe("versions without a state (review regression)", () => {
	it("an abort of a run blocked under a version without a state retires the old state document too", async () => {
		const open = await storeFile();
		let jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		const stateless = defineJob("notes.import", { ...importOptions(), version: 2, state: undefined });
		// The declaration's state type differs from `Import`'s: this host only lists and drops the blocked run.
		jobs = await opened(await open(), async () => ({ count: 0 }), undefined, stateless as unknown as typeof Import);
		expect(jobs.imports.running.value).toEqual([{ id: run.id, version: 1, phase: "blocked", reason: "version" }]);
		expect(await jobs.imports.abort(run.id, context)).toBe("marked");
		expect(await stored(jobs.store, "chord.jobs")).toEqual([]);
		expect(await stored(jobs.store, "chord.job-states")).toEqual([]);
		await jobs.close();
	});
});

describe("versions resolved by a reload (slice 7b §8)", () => {
	it("a persisted run blocked for its version at its load is resumed by the reload that brings its version", async () => {
		const open = await storeFile();
		const jobs = await opened(await open(), () => new Promise(() => {}));
		const run = await jobs.imports.start({ path: "a" }, context);
		await delivered();
		await jobs.crash();
		const store = await open();
		const finished: ImportOutcome[] = [];
		const serve = (declared: typeof Import) =>
			defineFacet((h) =>
				h.serve(Store, (_, self) => {
					self.job(declared, {
						run: async () => ({ count: 7 }),
						finish: async (outcome) => void finished.push(outcome),
					});
					return {};
				}),
			);
		const host = createHost({ store, onError: () => {} });
		await host.load([{ name: "notes", facet: serve(ImportV2) }], context);
		await delivered();
		expect(finished).toEqual([]);
		expect(await record(store, run.id)).toMatchObject({ version: 1, phase: "running" });
		await host.reload([{ name: "notes", facet: serve(Import) }], context);
		await sleepMs(20);
		expect(finished).toMatchObject([{ id: run.id, kind: "done", result: { count: 7 } }]);
		expect(await record(store, run.id)).toBeUndefined();
		await host.close(context);
		await store.close(context);
	});
});
