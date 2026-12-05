// ZCode audit finding 25: headless settle (NYCODE_SUBAGENT_HEADLESS_SETTLE=1). A `-p` or json run's settle boundary
// waits for its background runs to report, so the completion notice is queued before the process could exit.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { SUBAGENT_CHANNEL } from "../../../../src/extensions/_shared/events/subagent-events.ts";
import * as bgMod from "../../../../src/extensions/subagent/fleet/background.ts";
import { headlessSettleEnabled, registerHeadlessSettle } from "../../../../src/extensions/subagent/settle/index.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

const { tmp } = fleetTestEnv("settle-");
const saved = process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE;
afterEach(() => {
	if (saved === undefined) delete process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE;
	else process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = saved;
	bgMod.resetBackgroundRuns();
});

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

/** The settle on a fake API with a real bus; `log` records the order of notices and the settle's end. */
function boot() {
	const bus: Record<string, Array<(data: unknown) => void>> = {};
	const handlers: Record<string, Handler> = {};
	const events = {
		emit: (channel: string, data: unknown) => {
			for (const handler of bus[channel] ?? []) handler(data);
		},
		on: (channel: string, handler: (data: unknown) => void) => {
			bus[channel] = [...(bus[channel] ?? []), handler];
		},
	};
	const nycode = {
		events,
		on: (event: string, handler: Handler) => {
			handlers[event] = handler;
		},
	} as unknown as ExtensionAPI;
	registerHeadlessSettle(nycode);
	const settle = (ctx: Partial<ExtensionContext>) =>
		handlers.agent_before_settle?.({ type: "agent_before_settle" }, ctx as ExtensionContext);
	return { events, handlers, settle };
}

/** A background child that lives `ms` and then exits cleanly; its notice emits the stop event and logs "notice". */
function startRun(events: ReturnType<typeof boot>["events"], log: string[], ms: number): string {
	const child = join(tmp, `child-${ms}.mjs`);
	writeFileSync(child, `setTimeout(() => {}, ${ms});\n`);
	const id = bgMod.startBackgroundRun("fake", "go", { command: process.execPath, args: [child], cwd: tmp }, (run) => {
		events.emit(SUBAGENT_CHANNEL, { phase: "stop", agentType: run.agent, agentId: run.id });
		log.push("notice");
	});
	if (!id) throw new Error("background run refused");
	events.emit(SUBAGENT_CHANNEL, { phase: "start", agentType: "fake", agentId: id });
	return id;
}

describe("headless settle", () => {
	it("is off unless the flag is 1, and registers nothing then", () => {
		delete process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE;
		expect(headlessSettleEnabled()).toBe(false);
		expect(boot().handlers.agent_before_settle).toBeUndefined();
	});

	it("holds a print run's settle until the background run's notice is queued", async () => {
		process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = "1";
		const { events, settle } = boot();
		const log: string[] = [];
		startRun(events, log, 200);
		await settle({ hasUI: false, mode: "print" });
		log.push("settled");
		expect(log).toEqual(["notice", "settled"]);
	});

	it("does not wait in interactive or RPC sessions", async () => {
		process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = "1";
		const { events, settle } = boot();
		const log: string[] = [];
		const id = startRun(events, log, 2_000);
		await settle({ hasUI: true, mode: "tui" });
		await settle({ hasUI: false, mode: "rpc" });
		expect(log).toEqual([]);
		bgMod.cancelBackgroundRun(id);
	});

	it("stops waiting when the session shuts down", async () => {
		process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = "1";
		const { events, handlers, settle } = boot();
		const log: string[] = [];
		const id = startRun(events, log, 5_000);
		const waiting = settle({ hasUI: false, mode: "json" });
		handlers.session_shutdown?.({ type: "session_shutdown", reason: "quit" }, {} as ExtensionContext);
		await waiting;
		expect(log).toEqual([]);
		bgMod.cancelBackgroundRun(id);
	});
});
