// Worker starts on demand, worker base, close/baseDir guard, failure retries, stale locks and keep-alive.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { allow, deny } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { Control } from "../../fixtures/workers/control.ts";
import { context, ENTRY, fleet, Notes, Session, until } from "../support.ts";
import { LOCK_MODULE, stateOf } from "./workers-test-support.ts";

describe("starts on demand", () => {
	it("starts a worker for the first hold: starting, then running; its link binds the holder", async () => {
		const { server, workers, starts } = await fleet();
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1") !== undefined);
		expect(stateOf(workers.state.value, "S1")?.status).toBe("starting");
		await until(() => notes.state.value.kind === "live");
		expect(notes.label.value).toBe("S1 v1");
		await until(() => stateOf(workers.state.value, "S1")?.status === "running");
		expect(starts).toEqual(["session|S1"]);
		notes.release();
	});

	it("passes admit to its route: a denied principal starts no worker, an allowed one does (slice 14 §2.3)", async () => {
		const denied = await fleet({ admit: () => constant(deny("no workers for you")) });
		const refused = denied.server.hold(Notes, { id: "S1" }, context);
		await until(() => refused.state.value.kind === "failed");
		expect(refused.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "denied", error: { code: "forbidden", message: "no workers for you" } },
		});
		// Nothing forked, nothing even asked to start.
		expect([denied.starts, stateOf(denied.workers.state.value, "S1")]).toEqual([[], undefined]);
		refused.release();
		const allowed = await fleet({ admit: () => constant(allow(null)) });
		const notes = allowed.server.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind === "live");
		expect(allowed.starts).toEqual(["session|S1"]);
		notes.release();
	});

	it("binds through a load longer than the heartbeat: the link is made at the fork, the worker connects first", async () => {
		const { server, behaviours } = await fleet({ heartbeat: { ping: 50, close: 200 } });
		behaviours.set("S1", { loadMs: 600 });
		const notes = await server.get(Notes, { id: "S1" }, context);
		expect(notes.label.value).toBe("S1 v1");
		notes.release();
	});
});

describe('the worker base (decision "Workers start from the base code the server booted with")', () => {
	it("a worker started after an edit of the entry's imported source runs the code the base was built with", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-workers-base-"));
		// The fixture worker, plus a line naming its label and the file it was forked from.
		await writeFile(join(dir, "label.ts"), 'export const label = "boot";\n');
		await writeFile(
			join(dir, "entry.ts"),
			[
				`import ${JSON.stringify(ENTRY)};`,
				'import { label } from "./label.ts";',
				'process.stdout.write(["label", label, process.argv[1]].join(" ") + "\\n");',
			].join("\n"),
		);
		const { server, workers, output } = await fleet({ entry: join(dir, "entry.ts") });
		expect(workers.built).toBeUndefined();
		const built = await workers.build();
		expect(built.kind === "built" ? [...built.inputs.keys()] : built).toEqual(
			expect.arrayContaining([join(dir, "entry.ts"), join(dir, "label.ts"), ENTRY]),
		);
		// Half way through an edit: the source on disk no longer even parses.
		await writeFile(join(dir, "label.ts"), "export const label = ;\n");
		const notes = await server.get(Notes, { id: "S1" }, context);
		expect(notes.label.value).toBe("S1 v1");
		const line = output.find((each) => each.startsWith("session|S1 label "));
		expect(line).toMatch(/^session\|S1 label boot /);
		notes.release();
		// The worker ran from the bundle's file, which the component's close removes.
		const forkedFrom = line!.split(" ")[3]!;
		expect(existsSync(forkedFrom)).toBe(true);
		await workers.close(context);
		expect(existsSync(forkedFrom)).toBe(false);
		await rm(dir, { recursive: true, force: true });
	});

	it("forks without --enable-source-maps: Node parses no map of the base, whose maps lie beside its files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-workers-maps-"));
		await writeFile(
			join(dir, "entry.ts"),
			[
				`import ${JSON.stringify(ENTRY)};`,
				'process.stdout.write(["maps", process.sourceMapsEnabled, process.argv[1]].join(" ") + "\\n");',
			].join("\n"),
		);
		const { server, workers, output } = await fleet({ entry: join(dir, "entry.ts") });
		const notes = await server.get(Notes, { id: "S1" }, context);
		const line = output.find((each) => each.startsWith("session|S1 maps "));
		const [, , enabled, forkedFrom] = line!.split(" ");
		expect(enabled).toBe("false");
		expect(existsSync(`${forkedFrom}.map`)).toBe(true);
		notes.release();
		await workers.close(context);
		await rm(dir, { recursive: true, force: true });
	});

	it("close keeps the base's files until its workers exited: a closer's first lazy import still loads (Astra)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-workers-base-"));
		const { server, workers, behaviours, errors } = await fleet();
		behaviours.set("S1", { lazyOnClose: join(dir, "closed") });
		(await server.get(Notes, { id: "S1" }, context)).release();
		await workers.close(context);
		expect(await readFile(join(dir, "closed"), "utf8")).toBe("lazy chunk loaded at close");
		expect(errors).toEqual([]);
		await rm(dir, { recursive: true, force: true });
	});

	it("a start waits for the base's build, and starts it when nothing did", async () => {
		const { server, workers, starts } = await fleet();
		expect(workers.built).toBeUndefined();
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind === "live");
		expect(workers.built?.kind).toBe("built");
		expect(starts).toEqual(["session|S1"]);
		notes.release();
	});

	it("a broken entry fails its build and every start (worker_failed, the public start error); nothing forks", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-workers-base-"));
		await writeFile(join(dir, "entry.ts"), "export const broken = ;\n");
		const { server, workers, errors, starts } = await fleet({ entry: join(dir, "entry.ts") });
		const built = await workers.build();
		expect(built.kind === "failed" ? (built.error as Error).message : built).toMatch(/Unexpected ";"/);
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind === "failed");
		expect(notes.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "unavailable", message: "worker failed to start" } },
		});
		notes.release();
		// The app's start data is not asked for: the base fails the start first.
		expect(starts).toEqual([]);
		expect(errors).toMatchObject([{ kind: "worker_failed", address: "session|S1" }]);
		expect(stateOf(workers.state.value, "S1")?.status).toBe("failed");
		await rm(dir, { recursive: true, force: true });
	});
});

describe("the close and baseDir (ERNDL-1294 round 1, must 7: a guard)", () => {
	it("a route closing after its workers closed never touches a later fleet's baseDir (Astra 2)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-workers-fleets-"));
		const baseDir = join(dir, "bases");
		const a = await fleet({ baseDir });
		(await a.server.get(Notes, { id: "S1" }, context)).release();
		await a.workers.close(context);
		const b = await fleet({ baseDir });
		const held = await b.server.get(Notes, { id: "S1" }, context);
		const file = join(baseDir, "worker.mjs");
		expect(existsSync(file)).toBe(true);
		await a.server.close(context);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(existsSync(file)).toBe(true);
		held.release();
		await rm(dir, { recursive: true, force: true });
	});
});

describe("failures stay until retry or a rollout (R2)", () => {
	it("a start that throws fails the address: holders fail waiting with it, a new hold forks nothing; retry starts it", async () => {
		let fail = true;
		const { server, workers, errors, starts } = await fleet({
			start: async () => {
				if (fail) throw new Error("no data dir");
				return {};
			},
		});
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind === "failed");
		expect(notes.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "unavailable", message: "worker failed to start" } },
		});
		expect(stateOf(workers.state.value, "S1")).toMatchObject({
			status: "failed",
			error: { message: "worker failed to start" },
		});
		const again = server.hold(Notes, { id: "S1" }, context);
		await until(() => again.state.value.kind === "failed");
		expect(starts).toEqual(["session|S1"]);
		// The full error only for the app's logs (decision "Slice 10 fix round, worker errors in public").
		expect(errors).toMatchObject([
			{ kind: "worker_failed", address: "session|S1", error: { message: "no data dir" } },
		]);
		fail = false;
		await workers.retry(Session({ id: "S1" }), context);
		await until(() => notes.state.value.kind === "live" && again.state.value.kind === "live");
		expect(stateOf(workers.state.value, "S1")?.status).not.toBe("failed");
		notes.release();
		again.release();
	});

	it("a crash after ready stays failed (worker_exited, worker_failed), nothing restarts", async () => {
		const { server, workers, errors, starts } = await fleet();
		const notes = await server.get(Notes, { id: "S1" }, context);
		const control = await server.get(Control, { id: "S1" }, context);
		await control.crash(7, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(stateOf(workers.state.value, "S1")?.error?.message).toBe("worker exited (code 7)");
		expect(errors.map(({ kind }) => kind)).toEqual(["worker_exited", "worker_failed"]);
		await until(() => notes.state.value.kind === "failed");
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(starts).toEqual(["session|S1"]);
		notes.release();
		control.release();
	});

	it("a fatal crosses redacted: the secret never reaches the public state", async () => {
		const { server, workers, errors, behaviours } = await fleet();
		behaviours.set("S1", { fatal: "boom secret-token-123" });
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(stateOf(workers.state.value, "S1")?.error?.message).toBe("boom [redacted]");
		// Public: the state; the report's stderr tail is the app's to redact (a later test).
		expect(JSON.stringify(workers.state.value)).not.toContain("secret");
		expect(errors.find(({ kind }) => kind === "worker_failed")).toMatchObject({
			error: { message: "boom [redacted]" },
		});
		notes.release();
	});

	it("a running worker's lost link (a blocked event loop past the heartbeat): killed after the grace, its holders get a new worker past the lock file the kill left; a second within a minute fails the address", async () => {
		const { server, workers, starts, errors } = await fleet({ heartbeat: { ping: 100, close: 300 } });
		const notes = await server.get(Notes, { id: "S1" }, context);
		const control = await server.get(Control, { id: "S1" }, context);
		await control.block(20_000, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "stopping");
		// SIGKILL skipped the child's exit hooks: on macOS and the BSDs its lock's socket file was left, and the next start
		// cleared it (else the new child would fail closed on it).
		await until(() => starts.length === 2 && notes.state.value.kind === "live");
		await until(() => stateOf(workers.state.value, "S1")?.status === "running");
		expect(errors).toMatchObject([
			{ kind: "worker_link_lost", address: "session|S1", error: { message: "worker: link lost" } },
		]);
		// The new worker loses its link too: no restart loop, the address fails until `retry`.
		await until(() => control.state.value.kind === "live");
		await control.block(20_000, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(stateOf(workers.state.value, "S1")?.error?.message).toBe("worker lost its link");
		expect(errors.find(({ kind }) => kind === "worker_failed")).toMatchObject({
			error: { message: "worker: link lost" },
		});
		await until(() => notes.state.value.kind === "failed");
		expect(starts).toEqual(["session|S1", "session|S1"]);
		notes.release();
		control.release();
	});

	it("an exit before started fails the start; a worker that never connects is killed at the start timer", async () => {
		const { server, workers, behaviours, errors } = await fleet();
		behaviours.set("S1", { exit: 3 });
		const exited = server.hold(Notes, { id: "S1" }, context);
		await until(() => stateOf(workers.state.value, "S1")?.status === "failed");
		expect(stateOf(workers.state.value, "S1")?.error?.message).toBe("worker failed to start");
		expect(errors.find(({ kind }) => kind === "worker_failed")).toMatchObject({
			error: { message: expect.stringContaining("exited before it was ready (code 3)") },
		});
		exited.release();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			behaviours.set("S2", { connect: false });
			const silent = server.hold(Notes, { id: "S2" }, context);
			await waitFor(() => expect(stateOf(workers.state.value, "S2")?.status).toBe("starting"));
			await vi.advanceTimersByTimeAsync(60_000);
			await waitFor(() => expect(stateOf(workers.state.value, "S2")?.status).toBe("failed"));
			expect(stateOf(workers.state.value, "S2")?.error?.message).toBe("worker failed to start");
			expect(errors.findLast(({ kind }) => kind === "worker_failed")).toMatchObject({
				error: { message: expect.stringContaining("did not start within 60 s") },
			});
			silent.release();
		} finally {
			vi.useRealTimers();
		}
	});

	it("the start timer covers only the start: a slow load after connecting is not killed (Q4)", async () => {
		const { server, workers, behaviours } = await fleet();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			behaviours.set("S1", { hang: true });
			const notes = server.hold(Notes, { id: "S1" }, context);
			// The incarnation comes with the link's handshake, after `started` cleared the start timer: a forked worker
			// connects in its own time, so advancing the clock before it would fire the timer (CI flake).
			await waitFor(() => expect(stateOf(workers.state.value, "S1")?.incarnation).toBeDefined());
			expect(stateOf(workers.state.value, "S1")?.status).toBe("starting");
			await vi.advanceTimersByTimeAsync(120_000);
			expect(stateOf(workers.state.value, "S1")?.status).toBe("starting");
			expect(notes.state.value.kind).toBe("loading");
			notes.release();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('stale lock files (macOS, the BSDs; decision "Stale lock files are cleared by the starter")', () => {
	it("a start clears the lock file a killed worker of an earlier server left: the worker runs", async () => {
		const { server, workers, root } = await fleet();
		// What an earlier server's worker SIGKILLed while holding the lock leaves (nothing on Linux: an abstract socket).
		const name = `chord-test:${root}:${Session({ id: "S1" }).key}`;
		const script = `const { processLock } = await import(${JSON.stringify(LOCK_MODULE)}); await processLock(${JSON.stringify(name)}, {}); process.kill(process.pid, "SIGKILL");`;
		const killed = spawnSync(process.execPath, [
			"--experimental-strip-types",
			"--no-warnings",
			"--input-type=module",
			"-e",
			script,
		]);
		expect(killed.signal).toBe("SIGKILL");
		const notes = server.hold(Notes, { id: "S1" }, context);
		await until(() => notes.state.value.kind === "live");
		expect(stateOf(workers.state.value, "S1")?.status).not.toBe("failed");
		notes.release();
	});
});

describe("keep-alive (D9, R3, Q5)", () => {
	it("stops a worker idle since idleMs; a hold keeps one running; busy keeps it too", async () => {
		const { server, workers } = await fleet({ idleMs: 200 });
		const held = await server.get(Notes, { id: "held" }, context);
		const released = await server.get(Notes, { id: "free" }, context);
		const control = await server.get(Control, { id: "busy" }, context);
		await control.busy(1_500, context);
		control.release();
		released.release();
		await until(() => stateOf(workers.state.value, "free") === undefined);
		await new Promise((resolve) => setTimeout(resolve, 600));
		expect(stateOf(workers.state.value, "held")?.status).toBe("running");
		expect(stateOf(workers.state.value, "busy")?.status).toBe("running");
		await until(() => stateOf(workers.state.value, "busy") === undefined);
		held.release();
	});

	it("1,000 sequential local calls in a worker nobody holds send no message (Sol)", async () => {
		const { server, behaviours, output } = await fleet();
		behaviours.set("S1", { localCalls: 1_000 });
		// Released at once: the calls run 300 ms after the load, with no hold arriving (no reference keeps it busy).
		(await server.get(Notes, { id: "S1" }, context)).release();
		await until(() => output.some((line) => line.startsWith("session|S1 local calls sent")));
		expect(output).toContain("session|S1 local calls sent 0");
	});
});
