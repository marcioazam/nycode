// fork-notice (finding 18) and subagents-checkpoint (finding 21): custom messages sent from session_start and
// session_compact only with their flag on, only with a run still working, and without deliverAs or triggerTurn.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import { activeRuns } from "../../../../src/extensions/subagent/checkpoint/active-runs.ts";
import { cancelAllBackgroundRuns, startBackgroundRun } from "../../../../src/extensions/subagent/fleet/background.ts";
import * as store from "../../../../src/extensions/subagent/fleet/store.ts";
import { registerSessionNotices } from "../../../../src/extensions/subagent/session-notices.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";
import { baseRecord, must } from "../fleet-fixtures/fleet-records.ts";

const { tmp } = fleetTestEnv("session-notices-");
const idleChild = join(tmp, "idle-child.mjs");
writeFileSync(idleChild, "setInterval(() => {}, 1000)\n");

type Handler = (event: unknown, ctx: unknown) => unknown;
interface Sent {
	message: { customType: string; content: string; display: boolean };
	options?: unknown;
}

function setup(settings: object) {
	const handlers = new Map<string, Handler>();
	const sent: Sent[] = [];
	const nycode = {
		on: (event: string, handler: Handler) => void handlers.set(event, handler),
		getSettings: () => settings,
		sendMessage: (message: Sent["message"], options?: unknown) => void sent.push({ message, options }),
	};
	registerSessionNotices(nycode as unknown as ExtensionAPI);
	const ctx = { sessionManager: { getSessionId: () => "s1" } };
	return {
		sent,
		start: (reason: string) => handlers.get("session_start")?.({ type: "session_start", reason }, ctx),
		compact: (willRetry = false) => handlers.get("session_compact")?.({ type: "session_compact", willRetry }, ctx),
	};
}

const on = { experimental: { forkNotice: true, compactRunsCheckpoint: true } };

function startRun(task: string): string {
	const id = startBackgroundRun("worker", task, { command: process.execPath, args: [idleChild], cwd: tmp }, () => {});
	if (!id) throw new Error("run did not start");
	return id;
}

beforeEach(() => {
	delete process.env.NYCODE_SUBAGENT_DEPTH;
	delete process.env.NYCODE_SUBAGENT;
	vi.stubEnv("NYCODE_EXP_FORK_NOTICE", "");
	vi.stubEnv("NYCODE_EXP_COMPACT_RUNS", "");
	store.ensureFleetDir();
});
afterEach(() => {
	cancelAllBackgroundRuns();
	store.removeFleetDir();
	vi.unstubAllEnvs();
});

describe("activeRuns", () => {
	it("lists a running background run and drops it once cancelled", () => {
		expect(activeRuns()).toEqual([]);
		const id = startRun("do the thing");
		expect(activeRuns()).toEqual([{ id, agent: "worker", task: "do the thing" }]);
		cancelAllBackgroundRuns();
		expect(activeRuns()).toEqual([]);
	});
});

describe("activeRuns lanes", () => {
	it("includes a depth-1 lane of this process outside the registry, but not another process's or a finished one", () => {
		const dir = must(store.ensureFleetDir());
		store.writeRecord(dir, baseRecord("fg-00000001", { agent: "lane", task: "lane job" }));
		store.writeRecord(dir, baseRecord("fg-00000002", { ownerPid: process.pid + 1 }));
		store.writeRecord(dir, baseRecord("fg-00000003", { state: "done" }));
		store.writeRecord(dir, baseRecord("fg-00000004", { depth: 2 }));
		expect(activeRuns()).toEqual([{ id: "fg-00000001", agent: "lane", task: "lane job" }]);
	});
});

describe("fork-notice", () => {
	it("sends exactly one message with the run id on a fork, with no deliverAs or triggerTurn", () => {
		const id = startRun("long job");
		const { sent, start } = setup(on);
		start("fork");
		expect(sent).toHaveLength(1);
		expect(sent[0]?.message).toMatchObject({ customType: "fork-notice", display: false });
		expect(sent[0]?.message.content).toContain(id);
		expect(sent[0]?.options).toBeUndefined();
	});

	it("sends nothing for a fork without active runs", () => {
		const { sent, start } = setup(on);
		start("fork");
		expect(sent).toEqual([]);
	});

	it("sends nothing on startup, reload, resume or new, even with runs", () => {
		startRun("long job");
		const { sent, start } = setup(on);
		for (const reason of ["startup", "reload", "resume", "new"]) start(reason);
		expect(sent).toEqual([]);
	});

	it("sends nothing with the flag off, and the env variable turns it on", () => {
		startRun("long job");
		const off = setup({});
		off.start("fork");
		expect(off.sent).toEqual([]);
		vi.stubEnv("NYCODE_EXP_FORK_NOTICE", "1");
		const viaEnv = setup({});
		viaEnv.start("fork");
		expect(viaEnv.sent).toHaveLength(1);
	});
});

describe("subagents-checkpoint", () => {
	it("lists the active runs after a compaction", () => {
		const id = startRun("long job");
		const { sent, compact } = setup(on);
		compact();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.message).toMatchObject({ customType: "subagents-checkpoint", display: false });
		expect(sent[0]?.message.content).toContain(`- ${id} · worker · running · long job`);
		expect(sent[0]?.options).toBeUndefined();
	});

	it("also sends when the interrupted turn will be retried (overflow recovery)", () => {
		startRun("long job");
		const { sent, compact } = setup(on);
		compact(true);
		expect(sent).toHaveLength(1);
	});

	it("sends nothing without runs or with the flag off", () => {
		const empty = setup(on);
		empty.compact();
		expect(empty.sent).toEqual([]);
		startRun("long job");
		const off = setup({});
		off.compact();
		expect(off.sent).toEqual([]);
	});
});
