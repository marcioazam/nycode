// Achado 17 (B-06): plan mode tells the model about each phase once (not every turn), says when plan mode ends,
// reports a plan file edited after approval, and applies optional model/thinking profiles per phase.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriftWatch, FramingLatch, readSnapshot, snapshotPlan } from "../../../../src/core/plan/framing.ts";
import { createPhaseProfiles } from "../../../../src/core/plan/phase-profile.ts";
import { resolveNycodeSettings } from "../../../../src/core/settings/settings-nycode.ts";
import { fakeCtx, fakeNycode, type Loose, startExecution } from "../fake-nycode-api.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("FramingLatch", () => {
	it("delivers each phase once and again after a compaction; the end is announced elsewhere", () => {
		const latch = new FramingLatch();
		expect(latch.next("idle")).toEqual({ kind: "none" });
		expect(latch.next("planning")).toEqual({ kind: "enter_planning" });
		for (let i = 0; i < 4; i++) expect(latch.next("planning")).toEqual({ kind: "none" });
		latch.reset();
		expect(latch.next("planning")).toEqual({ kind: "enter_planning" });
		expect(latch.next("executing")).toEqual({ kind: "enter_executing" });
		expect(latch.next("idle")).toEqual({ kind: "none" });
		expect(latch.next("idle")).toEqual({ kind: "none" });
		latch.reset();
		expect(latch.next("idle")).toEqual({ kind: "none" });
	});
});

describe("approved plan drift", () => {
	it("keeps the approved text and reports each new divergence once", () => {
		const dir = mkdtempSync(join(tmpdir(), "plan-drift-"));
		dirs.push(dir);
		const file = join(dir, "plan.md");
		writeFileSync(file, "1. do a\n");
		const snapshot = snapshotPlan(file, new Date("2026-11-30T00:00:00Z"));
		expect(snapshot).toMatchObject({ path: file, content: "1. do a\n", approvedAt: "2026-11-30T00:00:00.000Z" });
		const watch = new DriftWatch();
		expect(watch.check(snapshot)).toBeUndefined();
		writeFileSync(file, "1. do b\n");
		const notice = watch.check(snapshot);
		expect(notice).toContain("[PLAN DRIFT]");
		expect(notice).toContain("<approved_plan>\n1. do a\n");
		expect(watch.check(snapshot)).toBeUndefined();
		rmSync(file);
		expect(watch.check(snapshot)).toContain("[PLAN DRIFT]");
		expect(watch.check(undefined)).toBeUndefined();
		expect(snapshotPlan(join(dir, "none.md"))).toBeUndefined();
		expect(readSnapshot(snapshot)).toEqual(snapshot);
		expect(readSnapshot({ path: 1 })).toBeUndefined();
		expect(readSnapshot(null)).toBeUndefined();
	});
});

describe("plan mode framing in the extension", () => {
	const injected = async (on: Loose, ctx: Loose) => (await on.before_agent_start({}, ctx))?.message;

	it("injects the planning rules once, again after a compaction, and nothing more once plan mode ends", async () => {
		const fake = fakeNycode();
		const ctx = fakeCtx();
		await fake.cmds.plan.handler("", ctx);
		expect((await injected(fake.on, ctx))?.content).toContain("[PLAN MODE ACTIVE]");
		expect(await injected(fake.on, ctx)).toBeUndefined();
		expect(await injected(fake.on, ctx)).toBeUndefined();
		fake.on.session_compact({}, ctx);
		expect((await injected(fake.on, ctx))?.content).toContain("[PLAN MODE ACTIVE]");
		await fake.cmds.plan.handler("", ctx);
		expect(await injected(fake.on, ctx)).toBeUndefined();
	});

	it("injects the execution steps once and records the approved plan", async () => {
		const fake = fakeNycode();
		const ctx = fakeCtx();
		await startExecution(fake, ctx);
		const first = await injected(fake.on, ctx);
		expect(first?.customType).toBe("plan-execution-context");
		expect(first?.content).toContain("1. Contar a.txt");
		expect(await injected(fake.on, ctx)).toBeUndefined();
		const state = fake.entries.filter((e) => e.customType === "plan-mode").at(-1)?.data;
		expect(state?.approved?.content).toContain("contar a.txt");
	});
});

describe("phase profiles", () => {
	function api() {
		const handlers: Record<string, (e: Loose) => void> = {};
		let thinking = "medium";
		const calls: string[] = [];
		const nycode = {
			on: (name: string, fn: (e: Loose) => void) => {
				handlers[name] = fn;
			},
			getThinkingLevel: () => thinking,
			setThinkingLevel: (level: string) => {
				thinking = level;
				calls.push(`thinking:${level}`);
				handlers.thinking_level_select?.({ level });
			},
			setModel: async (model: { id: string }) => {
				calls.push(`model:${model.id}`);
				handlers.model_select?.({ model, source: "set" });
				return true;
			},
		};
		const models: Record<string, { provider: string; id: string }> = {
			"a/plan": { provider: "a", id: "plan" },
			"a/base": { provider: "a", id: "base" },
		};
		const notify = vi.fn();
		const ctx = {
			model: models["a/base"],
			modelRegistry: { find: (p: string, id: string) => models[`${p}/${id}`] },
			ui: { notify },
		};
		return { nycode, handlers, calls, ctx, notify };
	}

	it("applies the phase profile and restores the pre-plan choice at the end", async () => {
		const a = api();
		const p = createPhaseProfiles(a.nycode as Loose, () => ({ planning: { model: "a/plan", thinking: "xhigh" } }));
		await p.enter("planning", a.ctx as Loose);
		await p.enter("executing", a.ctx as Loose);
		await p.enter("idle", a.ctx as Loose);
		expect(a.calls).toEqual(["model:plan", "thinking:xhigh", "model:base", "thinking:medium"]);
	});

	it("never overwrites a choice the user made by hand, and does nothing without profiles", async () => {
		const a = api();
		const p = createPhaseProfiles(a.nycode as Loose, () => ({ planning: { thinking: "high" } }));
		await p.enter("planning", a.ctx as Loose);
		a.handlers.model_select?.({ source: "cycle" });
		await p.enter("idle", a.ctx as Loose);
		expect(a.calls).toEqual(["thinking:high"]);
		const none = api();
		await createPhaseProfiles(none.nycode as Loose, () => ({})).enter("planning", none.ctx as Loose);
		expect(none.calls).toEqual([]);
	});

	it("warns about a profile model that does not exist", async () => {
		const a = api();
		await createPhaseProfiles(a.nycode as Loose, () => ({ executing: { model: "x/missing" } })).enter(
			"executing",
			a.ctx as Loose,
		);
		expect(a.notify).toHaveBeenCalledWith("Plan profile: model x/missing not found", "warning");
	});

	it("reads plan.profiles from settings, dropping malformed phases", () => {
		const resolved = resolveNycodeSettings(
			{
				plan: {
					profiles: {
						planning: { model: "a/b", thinking: "high" },
						executing: { model: "nomodel", thinking: "bogus" },
					},
				},
			} as Loose,
			{},
		);
		expect(resolved.plan.profiles).toEqual({ planning: { model: "a/b", thinking: "high" } });
		expect(resolveNycodeSettings({} as Loose, {}).plan.profiles).toEqual({});
	});
});
