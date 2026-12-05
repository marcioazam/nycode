import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DriftWatch, snapshotPlan } from "../../../src/core/plan/framing.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("DriftWatch", () => {
	// U01-RB-009
	it("re-reports drift when a plan file reverts to the approved content and drifts again to the same content", () => {
		const dir = mkdtempSync(join(tmpdir(), "plan-drift-"));
		dirs.push(dir);
		const planPath = join(dir, "plan.md");
		writeFileSync(planPath, "# Approved\n");
		const snapshot = snapshotPlan(planPath);
		expect(snapshot).toBeDefined();

		const watch = new DriftWatch();
		expect(watch.check(snapshot)).toBeUndefined();

		writeFileSync(planPath, "# Drifted\n");
		expect(watch.check(snapshot)).toContain("[PLAN DRIFT]");
		expect(watch.check(snapshot)).toBeUndefined();

		writeFileSync(planPath, "# Approved\n");
		expect(watch.check(snapshot)).toBeUndefined();

		writeFileSync(planPath, "# Drifted\n");
		expect(watch.check(snapshot)).toContain("[PLAN DRIFT]");
	});
});
