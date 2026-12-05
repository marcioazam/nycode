// The rollout step, GC, fix rounds, worker exit publishing and incarnation.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withAbortSignal } from "../../../../src/context/index.ts";
import { createHost } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import type { RolloutHost } from "../../../../src/node/plugins/index.ts";
import type { Workers } from "../../../../src/node/workers/index.ts";
import { expectCollected } from "../../../support/observation.ts";
import { holdNextCommit, memoryStore } from "../../../support/stores.ts";
import { Control } from "../../fixtures/workers/control.ts";
import { context, fleet, Notes, Session, type TestPrincipal, until } from "../support.ts";
import { alive, Journal, listed, reporting, stateOf } from "./workers-test-support.ts";

describe("the rollout step (§4)", () => {
	it("ships the current set to running workers, retries held failed ones, lists each", async () => {
		const { server, workers, plugins, label } = await fleet();
		const one = await server.get(Notes, { id: "S1" }, context);
		const two = await server.get(Notes, { id: "S2" }, context);
		const control = await server.get(Control, { id: "S3" }, context);
		const failed = await server.get(Notes, { id: "S3" }, context);
		await control.crash(1, context);
		await until(() => stateOf(workers.state.value, "S3")?.status === "failed");
		await label("v2");
		await until(() => plugins.state.value.dirty.includes("@test/notes"));
		const result = await plugins.rollout(
			[workers.step("workers")],
			await plugins.build(plugins.state.value.dirty, context),
			context,
		);
		const hosts = result.steps[0]!.hosts;
		expect(listed(hosts).sort()).toEqual([
			["session|S1", { added: [], changed: ["@test/notes"], removed: [] }],
			["session|S2", { added: [], changed: ["@test/notes"], removed: [] }],
			["session|S3", { added: ["@test/notes"], changed: [], removed: [] }],
		]);
		await until(() => one.label.value === "S1 v2" && two.label.value === "S2 v2" && failed.label.value === "S3 v2");
		expect(plugins.state.value.dirty).toEqual([]);
		for (const ref of [one, two, failed, control]) ref.release();
	});

	// ERNDL-1293 (decision 10 of ERNDL-1061): the rollout retried the failed addresses, which ended a stop's suspension.
	it("recovers a failed address without ending a stop's suspension: it stays stopped until retry", async () => {
		const { server, workers, plugins, behaviours, starts } = await fleet();
		behaviours.set("S1", { exit: 3 });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		await workers.stop(Session({ id: "S1" }), context);
		behaviours.delete("S1");
		const result = await plugins.rollout([workers.step("workers")], await plugins.build([], context), context);
		expect(result.steps[0]!.hosts).toEqual([]);
		expect(stateOf(workers.state.value, "S1")).toBeUndefined();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(starts).toEqual(["session|S1"]);
		expect(notes.state.value).toMatchObject({ cause: { error: { message: "session|S1: suspended" } } });
		await workers.retry(Session({ id: "S1" }), context);
		await until(() => notes.state.value.kind === "live");
		expect(starts).toEqual(["session|S1", "session|S1"]);
		notes.release();
	});

	it("lists a worker stopped cleanly during it as stopped and one that crashed with its error (it stays dirty)", async () => {
		const { server, workers, plugins, label } = await fleet();
		const one = await server.get(Notes, { id: "S1" }, context);
		const control = await server.get(Control, { id: "S2" }, context);
		await label("v2");
		await until(() => plugins.state.value.dirty.includes("@test/notes"));
		const built = await plugins.build(plugins.state.value.dirty, context);
		// Both workers block their event loops: their reloads wait; S1 is stopped meanwhile, S2 crashes before reading it.
		const first = await server.get(Control, { id: "S1" }, context);
		await first.block(400, context);
		await control.blockThenCrash(400, context);
		// Their event loops are blocked once their timers ran.
		await new Promise((resolve) => setTimeout(resolve, 50));
		const rolling = plugins.rollout([workers.step("workers")], built, context);
		await new Promise((resolve) => setTimeout(resolve, 50));
		const stopped = workers.stop(Session({ id: "S1" }), context);
		const result = await rolling;
		await stopped;
		expect(listed(result.steps[0]!.hosts).sort()).toEqual([
			["session|S1", "stopped"],
			["session|S2", "worker: its link is gone"],
		]);
		expect(plugins.state.value.dirty).toEqual(["@test/notes"]);
		for (const ref of [one, first, control]) ref.release();
	});

	it("a worker starting during it gets the new set: a start after the rollout loads it", async () => {
		const { server, workers, plugins, label } = await fleet();
		await label("v2");
		await until(() => plugins.state.value.dirty.includes("@test/notes"));
		await plugins.rollout(
			[workers.step("workers")],
			await plugins.build(plugins.state.value.dirty, context),
			context,
		);
		const notes = await server.get(Notes, { id: "S9" }, context);
		expect(notes.label.value).toBe("S9 v2");
		notes.release();
	});

	it("an aborted wait lists the worker aborted; its late reply keeps the child's slot until it arrives", async () => {
		const { server, workers, plugins, label } = await fleet();
		const control = await server.get(Control, { id: "S1" }, context);
		const notes = await server.get(Notes, { id: "S1" }, context);
		await label("v2");
		await until(() => plugins.state.value.dirty.includes("@test/notes"));
		const built = await plugins.build(plugins.state.value.dirty, context);
		await control.block(300, context);
		await new Promise((resolve) => setTimeout(resolve, 50));
		const abort = new AbortController();
		const step = workers.step("workers");
		const waited = plugins.rollout([step], built, withAbortSignal(abort.signal, context));
		setTimeout(() => abort.abort(new Error("stop waiting")), 50);
		const first = await waited;
		expect(listed(first.steps[0]!.hosts)).toEqual([["session|S1", "stop waiting"]]);
		expect(plugins.state.value.dirty).toEqual(["@test/notes"]);
		await label("v3");
		await until(() => plugins.state.value.dirty.includes("@test/notes"));
		const next = await plugins.rollout([step], await plugins.build(plugins.state.value.dirty, context), context);
		expect(listed(next.steps[0]!.hosts)).toEqual([
			["session|S1", { added: [], changed: ["@test/notes"], removed: [] }],
		]);
		await until(() => notes.label.value === "S1 v3");
		control.release();
		notes.release();
	});
});

describe("GC", () => {
	// Real forks are costly (100 took the suite from 103 s to 700 s on one CPU at 1,000): 100 here; the 1,000 failed and
	// retried addresses below cover the per-address records and suspensions at scale.
	// ERNDL-1296 round 3 (Fable, Astra): a starting worker kept its start message's whole builds (sources included)
	// until `ready`; it keeps only their digests and failed builds.
	it("a build a rollout replaced is collectable while a worker that started with it is still starting", async () => {
		const { server, workers, plugins, behaviours, label } = await fleet();
		const replaced = new WeakRef(plugins.current("worker")![0]!.built);
		behaviours.set("S1", { hang: true });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1")?.incarnation !== undefined);
		await label("v2");
		const built = await plugins.build(["@test/notes"], context);
		// The reload waits for a `ready` that never comes: the deadline ends the wait.
		await plugins.rollout([workers.step("v2")], built, withAbortSignal(AbortSignal.timeout(100), context));
		expect(plugins.current("worker")![0]!.built).toBe(built.facets[0]);
		await expectCollected(replaced);
		notes.release();
	});

	it("100 addresses started and stopped leave no state, no record, no suspension (Astra, Sol)", async () => {
		const refs: WeakRef<object>[] = [];
		const { server, workers } = await fleet({
			start: async (address) => {
				refs.push(new WeakRef(address));
				return {};
			},
		});
		// Twenty at a time: each a real fork, start, hold, stop and exit.
		for (let batch = 0; batch < 5; batch++) {
			await Promise.all(
				Array.from({ length: 20 }, async (_, index) => {
					const id = `R${batch * 20 + index}`;
					const notes = await server.get(Notes, { id }, context);
					notes.release();
					await workers.stop(Session({ id }), context);
				}),
			);
		}
		expect(workers.state.value).toEqual({});
		await expectCollected(...refs);
	});

	it("1,000 failed and retried addresses leave no state, no record and no suspension", async () => {
		const refs: WeakRef<object>[] = [];
		const { server, workers } = await fleet({
			start: async (address) => {
				refs.push(new WeakRef(address));
				throw new Error("no worker");
			},
		});
		for (let i = 0; i < 1_000; i++) {
			const id = `A${i}`;
			const ref = server.hold(Notes, { id }, context);
			await until(() => ref.state.value.kind === "failed");
			ref.release();
			await workers.stop(Session({ id }), context);
			await workers.retry(Session({ id }), context);
		}
		expect(workers.state.value).toEqual({});
		await expectCollected(...refs.slice(0, 50));
	});
});

describe("fix round 2", () => {
	// Astra's recheck R3: a throwing `principal(address)` reached the guest with its message, the child left starting.
	it("a throwing principal hook fails the start with the public message; the error stays private", async () => {
		const { server, workers, errors } = await fleet({
			principal: () => {
				throw new Error("secret token=sk-1 at /home/owner/private");
			},
		});
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind === "failed");
		expect(JSON.stringify(notes.state.value)).not.toContain("secret");
		expect(notes.state.value).toMatchObject({
			kind: "failed",
			cause: { error: { message: "worker failed to start" } },
		});
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(stateOf(workers.state.value, "S1")).toMatchObject({ error: { message: "worker failed to start" } });
		// Opus's second recheck: the component's own kill of a failed start is no `worker_exited`.
		await until(() => errors.length > 0);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(errors).toMatchObject([
			{ kind: "worker_failed", address: "session|S1", error: { message: expect.stringContaining("secret") } },
		]);
		notes.release();
	});

	it("a throwing authorize refuses the hold (forbidden); the error stays private, reported authorize_failed", async () => {
		const { server, errors, starts } = await fleet({
			authorize: () => {
				throw new Error("secret lookup");
			},
		});
		const remote = createHost<TestPrincipal>({ onError: () => {} });
		const [up, down] = memoryLinkPair();
		server.accept(up, { principal: { kind: "guest", id: "g" } }, context);
		remote.connect(down, { principal: { kind: "server" } }, context);
		await remote.load([], context);
		const notes = remote.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind !== "loading");
		expect(JSON.stringify(notes.state.value)).not.toContain("secret");
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "forbidden" } } });
		expect([errors, starts]).toMatchObject([[{ kind: "authorize_failed", address: "session|S1" }], []]);
		notes.release();
		await remote.close(context);
	});
});

describe("fix round 1", () => {
	it("close during a forked start that never connects returns at once, no failure (Opus F1)", async () => {
		const { server, workers, behaviours, errors } = await fleet();
		behaviours.set("S1", { connect: false });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "starting");
		const started = Date.now();
		await workers.close(context);
		expect(Date.now() - started).toBeLessThan(5_000);
		expect(errors).toEqual([]);
		notes.release();
	});

	it("close during an app's start that ignores its signal returns at once; nothing forks after it (Sol)", async () => {
		let forked = false;
		const { server, workers, errors } = await fleet({ start: () => new Promise<never>(() => {}) });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await new Promise((resolve) => setTimeout(resolve, 50));
		await workers.close(context);
		forked = stateOf(workers.state.value, "S1") !== undefined;
		expect([forked, errors]).toEqual([false, []]);
		notes.release();
	});

	it("a stop during the worker's startup is a stop: its closers run, nothing fails (Astra)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-workers-log-"));
		const { server, workers, behaviours, errors } = await fleet();
		behaviours.set("S1", { loadMs: 5_000, closeMs: 200, log: join(dir, "log") });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1") !== undefined);
		await new Promise((resolve) => setTimeout(resolve, 300));
		await workers.stop(Session({ id: "S1" }), context);
		expect(errors).toEqual([]);
		expect(await readFile(join(dir, "log"), "utf8")).toBe("store\nhost\n");
		notes.release();
		await rm(dir, { recursive: true, force: true });
	});

	it("a reload queued behind one the child never answers settles when the child exits (Astra)", async () => {
		const { server, workers, plugins, label } = await fleet();
		const control = await server.get(Control, { id: "S1" }, context);
		await label("v2");
		await until(() => plugins.state.value.dirty.length > 0);
		const built = await plugins.build(plugins.state.value.dirty, context);
		await control.blockThenCrash(600, context);
		await new Promise((resolve) => setTimeout(resolve, 50));
		const first = plugins.rollout([workers.step("one")], built, context);
		await new Promise((resolve) => setTimeout(resolve, 50));
		const second = plugins.rollout([workers.step("two")], built, context);
		const outcomes = await Promise.all([first, second]);
		expect(outcomes.map((result) => listed(result.steps[0]!.hosts))).toEqual([
			[["session|S1", "worker: its link is gone"]],
			[["session|S1", "worker: its link is gone"]],
		]);
		control.release();
	});

	it("a plugin whose evaluation failed is shipped again by the next rollout and stays dirty (Astra)", async () => {
		const { server, workers, plugins, root } = await fleet();
		const notes = await server.get(Notes, { id: "S1" }, context);
		await writeFile(
			join(root, "notes", "label.ts"),
			'throw new Error("evaluation failed");\nexport const label = "v2";\n',
		);
		await until(() => plugins.state.value.dirty.length > 0);
		const built = await plugins.build(plugins.state.value.dirty, context);
		const failed = (result: { steps: readonly { hosts: readonly RolloutHost[] }[] }) => {
			const [entry] = result.steps[0]!.hosts;
			return entry !== undefined && entry.kind === "reloaded"
				? entry.report.failed.map(({ plugin }) => plugin)
				: entry;
		};
		expect(failed(await plugins.rollout([workers.step("one")], built, context))).toEqual(["@test/notes"]);
		expect(failed(await plugins.rollout([workers.step("two")], built, context))).toEqual(["@test/notes"]);
		expect(plugins.state.value.dirty).toEqual(["@test/notes"]);
		expect(notes.label.value).toBe("S1 v1");
		notes.release();
	});

	it("two rollouts started together each ship their own build; the later one stays (Astra)", async () => {
		const { server, workers, plugins, label } = await fleet();
		const notes = await server.get(Notes, { id: "S1" }, context);
		await label("v2");
		const v2 = await plugins.build(["@test/notes"], context);
		await label("v3");
		const v3 = await plugins.build(["@test/notes"], context);
		const results = await Promise.all([
			plugins.rollout([workers.step("v2")], v2, context),
			plugins.rollout([workers.step("v3")], v3, context),
		]);
		for (const result of results) {
			expect(listed(result.steps[0]!.hosts)).toEqual([
				["session|S1", { added: [], changed: ["@test/notes"], removed: [] }],
			]);
		}
		await until(() => notes.label.value === "S1 v3");
		notes.release();
	});

	it("reaps a worker that closed its own IPC channel and lives on: killed after the grace, a lost link its holder gets a new worker for (Sol)", async () => {
		const { server, workers, behaviours, starts, errors } = await fleet();
		behaviours.set("S1", { disconnectAndBlock: true });
		const notes = await server.get(Notes, { id: "S1" }, context);
		behaviours.delete("S1");
		await until(() => errors.some(({ kind }) => kind === "worker_link_lost"));
		await until(() => starts.length === 2 && notes.state.value.kind === "live");
		expect(stateOf(workers.state.value, "S1")?.status).not.toBe("failed");
		notes.release();
	});

	it("keeps no reload report once consumed: the reload queue settles to nothing (Sol)", async () => {
		const env = await fleet();
		const notes = await env.server.get(Notes, { id: "S1" }, context);
		const report = await (async () => {
			await env.label("v2");
			const built = await env.plugins.build(["@test/notes"], context);
			const result = await env.plugins.rollout([env.workers.step("workers")], built, context);
			const [entry] = result.steps[0]!.hosts;
			if (entry === undefined || entry.kind !== "reloaded") throw new Error("no report");
			return new WeakRef(entry.report);
		})();
		await expectCollected(report);
		notes.release();
	});

	it("keeps a worker's stderr out of the public state: only worker_failed carries its tail (Astra)", async () => {
		const { server, workers, behaviours, errors } = await fleet();
		behaviours.set("S1", { fatal: "boom secret-token-123" });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(JSON.stringify(workers.state.value)).not.toContain("secret");
		expect(JSON.stringify(notes.state.value)).not.toContain("secret");
		const failure = errors.find(({ kind }) => kind === "worker_failed");
		expect(failure).toMatchObject({ stderrTail: expect.stringContaining("secret-token-123") });
		notes.release();
	});
});

describe("a worker's exit (decision \"A worker's exit is published after its link's work ended\")", () => {
	it("a worker that reports and exits in the same turn: its link is closed before its exit is published, no transaction of its reports commits", async () => {
		const published = Promise.withResolvers<void>();
		const log = { received: [] as string[], outcomes: [] as string[] };
		const { server, workers, behaviours } = await fleet({
			// Each report's transaction runs right after the exit was published.
			facets: [{ name: "@test/reports", facet: reporting(log, { before: published.promise }) }],
			onError: (error) => {
				if (error.kind === "worker_exited") published.resolve();
			},
		});
		// The channel outlives the worker: nothing but the component closes its link at the exit.
		behaviours.set("S1", { holdsChannel: true });
		const journal = await server.get(Journal, {}, context);
		const control = await server.get(Control, { id: "S1" }, context);
		// One report whose handler waits when the worker exits, one sent in the turn of the exit.
		await control.report("waiting", context);
		await until(() => log.received.includes("waiting"));
		control.reportAndExit("last", context).catch(() => {});
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		await until(() => log.outcomes.length > 0);
		await new Promise((resolve) => setTimeout(resolve, 200));
		// `last` was handled before the exit and aborted with it, or never handled.
		expect(log.outcomes.filter((outcome) => outcome !== "last unavailable")).toEqual(["waiting unavailable"]);
		expect(journal.lines.value).toEqual([]);
		journal.release();
		control.release();
	});

	it("a commit a report queued in the store before the exit lands before the exit is published; until then the state shows the worker and nothing starts", async () => {
		const store = await memoryStore();
		const log = { received: [] as string[], outcomes: [] as string[] };
		let journal: Awaited<ReturnType<typeof holdJournal>> | undefined;
		let atExit: readonly string[] | undefined;
		const { server, workers, starts, errors } = await fleet({
			store,
			facets: [{ name: "@test/reports", facet: reporting(log, { persist: true }) }],
			onError: (error) => {
				if (error.kind === "worker_exited") atExit = journal?.lines.value;
			},
		});
		const holdJournal = () => server.get(Journal, {}, context);
		journal = await holdJournal();
		const notes = await server.get(Notes, { id: "S1" }, context);
		const control = await server.get(Control, { id: "S1" }, context);
		const running = stateOf(workers.state.value, "S1");
		const held = holdNextCommit(store);
		await control.report("queued", context);
		await held.entered;
		await control.crash(7, context);
		// Its link is closed at its exit: the holder sees that at once.
		await until(() => notes.state.value.kind !== "live" && !alive(running!.pid!));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(stateOf(workers.state.value, "S1")).toEqual(running);
		expect(errors).toEqual([]);
		expect(starts).toEqual(["session|S1"]);
		held.release();
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(atExit).toEqual(["queued"]);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(starts).toEqual(["session|S1"]);
		journal.release();
		notes.release();
		control.release();
		await workers.close(context);
		await server.close(context);
		await store.close(context);
	});

	it("a stop resolves once the exit was published, after the commits its worker queued", async () => {
		const store = await memoryStore();
		const log = { received: [] as string[], outcomes: [] as string[] };
		const { server, workers } = await fleet({
			store,
			facets: [{ name: "@test/reports", facet: reporting(log, { persist: true }) }],
		});
		const journal = await server.get(Journal, {}, context);
		const control = await server.get(Control, { id: "S1" }, context);
		const { pid } = stateOf(workers.state.value, "S1")!;
		const held = holdNextCommit(store);
		await control.report("queued", context);
		await held.entered;
		let stopped = false;
		const stop = (workers as Workers<typeof Session>).stop(Session({ id: "S1" }), context).then(() => {
			stopped = true;
		});
		await until(() => !alive(pid!));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(stopped).toBe(false);
		expect(stateOf(workers.state.value, "S1")?.status).toBe("stopping");
		held.release();
		await stop;
		expect(stateOf(workers.state.value, "S1")).toBeUndefined();
		expect(journal.lines.value).toEqual(["queued"]);
		journal.release();
		control.release();
		await workers.close(context);
		await server.close(context);
		await store.close(context);
	});
});

describe("a worker's incarnation", () => {
	it("is in the state before its first call is handled: a report its startup sends finds it, long before ready", async () => {
		const log = { received: [] as string[], outcomes: [] as string[] };
		let workers: Workers<typeof Session> | undefined;
		const seen = (incarnation: string): string => {
			const state = stateOf(workers?.state.value, "S1");
			return `${state?.status} ${state?.incarnation === incarnation ? "known" : "unknown"}`;
		};
		const env = await fleet({ facets: [{ name: "@test/reports", facet: reporting(log, { seen }) }] });
		workers = env.workers;
		env.behaviours.set("S1", { reportAtStart: "startup" });
		// What the state's watchers are told, as `status known?`.
		const published: string[] = [];
		const watch = await workers.state.watch(context);
		watch.start(async () => {
			const state = stateOf(workers?.state.value, "S1");
			if (state !== undefined) published.push(`${state.status} ${state.incarnation !== undefined}`);
		});
		const control = await env.server.get(Control, { id: "S1" }, context);
		// The startup's call was answered: the worker went on to `ready`.
		await until(() => stateOf(workers?.state.value, "S1")?.status === "running");
		await control.report("later", context);
		await until(() => log.received.length === 2);
		expect(log.received).toEqual(["startup starting known", "later running known"]);
		// Published at the handshake, not only with the next change of the worker's status.
		expect(published).toContain("starting true");
		watch.stop();
		const first = stateOf(workers.state.value, "S1")!.incarnation;
		expect(first).toEqual(expect.any(String));
		// Another run of the worker is another incarnation.
		await control.crash(7, context);
		await until(() => stateOf(workers?.state.value, "S1")?.status === "failed");
		expect(stateOf(workers.state.value, "S1")).not.toHaveProperty("incarnation");
		await workers.retry(Session({ id: "S1" }), context);
		await until(() => stateOf(workers?.state.value, "S1")?.status === "running");
		expect(stateOf(workers.state.value, "S1")!.incarnation).not.toBe(first);
		control.release();
	});
});
