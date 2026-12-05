import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { SUBAGENT_CHANNEL } from "../../../../src/extensions/_shared/events/subagent-events.ts";
import * as bgMod from "../../../../src/extensions/subagent/fleet/background.ts";
import { registerHeadlessSettle } from "../../../../src/extensions/subagent/settle/index.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

const { tmp } = fleetTestEnv("settle-hard-");
const saved = process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE;

afterEach(() => {
	if (saved === undefined) delete process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE;
	else process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = saved;
	bgMod.resetBackgroundRuns();
});

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

function boot() {
	const bus = new Map<string, Set<(data: unknown) => void>>();
	const handlers: Record<string, Handler> = {};
	const events = {
		emit: (channel: string, data: unknown) => {
			for (const listener of bus.get(channel) ?? []) listener(data);
		},
		on: (channel: string, listener: (data: unknown) => void) => {
			const set = bus.get(channel) ?? new Set();
			set.add(listener);
			bus.set(channel, set);
			return () => {
				set.delete(listener);
			};
		},
	};
	const nycode = {
		events,
		on: (event: string, handler: Handler) => {
			handlers[event] = handler;
		},
	} as unknown as ExtensionAPI;
	registerHeadlessSettle(nycode);
	return {
		bus,
		events,
		handlers,
		settle: (ctx: Partial<ExtensionContext>) =>
			handlers.agent_before_settle?.({ type: "agent_before_settle" }, ctx as ExtensionContext),
	};
}

describe("settle/index.ts hardening (U02-EXT35-010)", () => {
	it("ignores a late start event for an already-finished background run instead of hanging", async () => {
		process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = "1";
		const { events, settle } = boot();
		const child = join(tmp, "fast-child.mjs");
		writeFileSync(child, "process.exit(0);\n", "utf-8");

		let finished: (() => void) | undefined;
		const done = new Promise<void>((resolve) => {
			finished = resolve;
		});
		const id = bgMod.startBackgroundRun(
			"fake",
			"fast",
			{ command: process.execPath, args: [child], cwd: tmp },
			() => {
				finished?.();
			},
		);
		if (!id) throw new Error("expected background run id");
		await done;

		// Emit start after completion: settle must return immediately without hanging.
		events.emit(SUBAGENT_CHANNEL, { phase: "start", agentType: "fake", agentId: id });
		await settle({ hasUI: false, mode: "print" });
	});

	it("wakes all concurrent agent_before_settle waiters and unsubscribes on session_shutdown", async () => {
		process.env.NYCODE_SUBAGENT_HEADLESS_SETTLE = "1";
		const { bus, events, handlers, settle } = boot();
		const child = join(tmp, "slow-child.mjs");
		writeFileSync(child, "setTimeout(() => {}, 5_000);\n", "utf-8");

		const id = bgMod.startBackgroundRun(
			"fake",
			"slow",
			{ command: process.execPath, args: [child], cwd: tmp },
			() => {},
		);
		if (!id) throw new Error("expected background run id");
		events.emit(SUBAGENT_CHANNEL, { phase: "start", agentType: "fake", agentId: id });

		const first = settle({ hasUI: false, mode: "print" });
		const second = settle({ hasUI: false, mode: "json" });
		expect(bus.get(SUBAGENT_CHANNEL)?.size).toBe(1);

		handlers.session_shutdown?.({ type: "session_shutdown", reason: "quit" }, {} as ExtensionContext);
		await Promise.all([first, second]);
		expect(bus.get(SUBAGENT_CHANNEL)?.size).toBe(0);
		bgMod.cancelBackgroundRun(id);
	});
});
