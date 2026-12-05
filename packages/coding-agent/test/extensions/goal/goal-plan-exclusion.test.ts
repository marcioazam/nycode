// ZCode audit finding 15: /plan and /goal never run at the same time. Both extensions load on one shared event bus,
// as Nycode wires them; /plan -> execute -> /goal keeps working.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import goalExtension from "../../../src/extensions/goal/index.ts";
import { fakeCtx, fakeNycode, fakeUi, type Loose, startExecution } from "../plan-mode/fake-nycode-api.ts";

const tmp = mkdtempSync(join(tmpdir(), "goal-plan-"));
const saved = { home: process.env.HOME, agentDir: process.env[ENV_AGENT_DIR] };
beforeAll(() => {
	// /goal reads user and managed settings (hooks restrictions): never the real ones.
	process.env.HOME = tmp;
	process.env[ENV_AGENT_DIR] = join(tmp, "agent");
	setManagedSettingsPath(join(tmp, "managed-settings.json"));
});
afterAll(() => {
	setManagedSettingsPath(undefined);
	for (const [key, value] of [
		["HOME", saved.home],
		[ENV_AGENT_DIR, saved.agentDir],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(tmp, { recursive: true, force: true });
});

/** Plan mode on its fake API, and /goal on a second fake sharing the same bus. */
function boot() {
	const plan = fakeNycode();
	const notes: string[] = [];
	const goalSent: string[] = [];
	const userSent: string[] = [];
	plan.nycode.sendUserMessage = (text: string) => userSent.push(text);
	let goalCommand: Loose;
	const goalApi: Loose = {
		// The extension also registers /guided-goal; keep /goal.
		registerCommand: (name: string, def: Loose) => {
			if (name === "goal") goalCommand = def;
		},
		registerMessageRenderer: () => {},
		on: () => {},
		events: plan.nycode.events,
		sendMessage: (message: Loose) => goalSent.push(message.content),
		appendEntry: () => {},
	};
	goalExtension(goalApi as ExtensionAPI);
	const ctx: Loose = fakeCtx({
		cwd: tmp,
		ui: fakeUi({ notify: (text: string) => notes.push(text), theme: { fg: (_c: string, s: string) => s } }),
		isProjectTrusted: () => true,
		waitForIdle: async () => {},
	});
	const goal = (args: string) => goalCommand.handler(args, ctx);
	const planActive = () => plan.emitted.filter(([channel]) => channel === "nycode:plan-mode").at(-1)?.[1]?.active;
	return { plan, ctx, goal, notes, goalSent, userSent, planActive };
}

describe("plan and goal exclusion", () => {
	it("refuses /goal while plan mode is active, without starting a turn", async () => {
		const h = boot();
		await h.plan.cmds.plan.handler("", h.ctx);
		expect(h.planActive()).toBe(true);
		await h.goal("tests pass");
		expect(h.notes.at(-1)).toMatch(/Modo de planejamento ativo: \/goal não roda junto com \/plan/);
		expect(h.goalSent).toEqual([]);
	});

	it("refuses /plan (and its task) while a goal is active, and allows it after /goal clear", async () => {
		const h = boot();
		await h.goal("tests pass");
		expect(h.goalSent).toHaveLength(1);
		const tools = h.plan.active();
		await h.plan.cmds.plan.handler("design the cache", h.ctx);
		expect(h.notes.at(-1)).toBe("A /goal is active: plan mode cannot run alongside it. Run /goal clear first.");
		expect(h.planActive()).not.toBe(true);
		expect(h.plan.active()).toEqual(tools);
		expect(h.userSent).toEqual([]);
		// The shortcut goes through the same toggle.
		await h.plan.shortcuts[0]?.handler(h.ctx);
		expect(h.planActive()).not.toBe(true);

		await h.goal("clear");
		await h.plan.cmds.plan.handler("design the cache", h.ctx);
		expect(h.planActive()).toBe(true);
		expect(h.userSent).toEqual(["design the cache"]);
	});

	it("keeps /plan -> execute -> /goal working", async () => {
		const h = boot();
		await startExecution(h.plan, h.ctx);
		expect(h.planActive()).toBe(false);
		await h.goal("all plan steps done");
		expect(h.goalSent).toHaveLength(1);
		expect(h.goalSent[0]).toMatch(/condition: "all plan steps done"/);
	});
});
