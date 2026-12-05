import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
	childNestingEnv,
	claimSpawns,
	maxSubagentDepth,
	parallelConcurrency,
	recordSpawnCost,
	subagentDepth,
} from "../../../../src/extensions/subagent/nesting/index.ts";
import { respawnDelayMs } from "../../../../src/extensions/subagent/respawn/index.ts";

const roots: string[] = [];
function freshRoot(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	roots.push(dir);
	return dir;
}

afterAll(() => {
	for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

describe("nesting/index.ts hardening (U02-EXT35-004)", () => {
	it("treats empty or whitespace env vars as unset instead of 0", () => {
		expect(subagentDepth({ NYCODE_SUBAGENT: "1", NYCODE_SUBAGENT_DEPTH: "" })).toBe(1);
		expect(subagentDepth({ NYCODE_SUBAGENT: "1", NYCODE_SUBAGENT_DEPTH: "   " })).toBe(1);
		expect(subagentDepth({ NYCODE_SUBAGENT_DEPTH: "" })).toBe(0);
		expect(maxSubagentDepth({ NYCODE_SUBAGENT_MAX_DEPTH: "" })).toBe(3);
		expect(parallelConcurrency({ NYCODE_SUBAGENT_DEPTH: "1", NYCODE_SUBAGENT_NESTED_CONCURRENCY: "" })).toBe(2);

		const root = freshRoot("nesting-empty-env-");
		expect(claimSpawns(1, { NYCODE_MAX_BUDGET_USD: "" }, root)).toBeUndefined();
		expect(claimSpawns(1, { NYCODE_MAX_BUDGET_USD: "   " }, root)).toBeUndefined();

		const childEnv = {
			NYCODE_SUBAGENT: "1",
			NYCODE_SUBAGENT_DEPTH: "1",
			NYCODE_SUBAGENT_TREE: "empty-cost",
			NYCODE_SUBAGENT_COST_BUDGET: "",
			NYCODE_SUBAGENT_BUDGET: "",
		};
		expect(claimSpawns(5, childEnv, root)).toBeUndefined();
		recordSpawnCost(25, childEnv, root);
		expect(claimSpawns(1, childEnv, root)).toContain("Subagent cost budget spent");
	});

	it("ignores non-finite/negative costs and bounds NYCODE_SUBAGENT_TREE length", () => {
		const root = freshRoot("nesting-cost-guard-");
		const env = { NYCODE_SUBAGENT_DEPTH: "1", NYCODE_SUBAGENT_TREE: "finite-only" };
		recordSpawnCost(Number.POSITIVE_INFINITY, env, root);
		recordSpawnCost(Number.NaN, env, root);
		recordSpawnCost(-10, env, root);
		expect(claimSpawns(1, env, root)).toBeUndefined();

		// Pre-populated negative/Infinity cost files cannot lower or poison spent budget.
		const dir = join(root, "nycode-subagent-tree-finite-only");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "cost-neg"), "-100", "utf-8");
		writeFileSync(join(dir, "cost-inf"), "Infinity", "utf-8");
		recordSpawnCost(25, env, root);
		expect(claimSpawns(1, env, root)).toContain("25.00 of 20 USD");

		const longTree = "a".repeat(300);
		const inherited = childNestingEnv({ NYCODE_SUBAGENT_DEPTH: "1", NYCODE_SUBAGENT_TREE: longTree });
		expect(inherited.NYCODE_SUBAGENT_TREE.length).toBeLessThanOrEqual(128);
		expect(inherited.NYCODE_SUBAGENT_TREE).not.toBe(longTree);
	});

	it("property: env parsers stay within integer bounds and emit safe tree IDs", () => {
		const optStr = fc.option(fc.string({ maxLength: 160 }), { nil: undefined });
		fc.assert(
			fc.property(optStr, optStr, optStr, optStr, (depth, maxDepth, conc, tree) => {
				const env: Record<string, string | undefined> = {
					...(depth !== undefined ? { NYCODE_SUBAGENT_DEPTH: depth } : {}),
					...(maxDepth !== undefined ? { NYCODE_SUBAGENT_MAX_DEPTH: maxDepth } : {}),
					...(conc !== undefined ? { NYCODE_SUBAGENT_NESTED_CONCURRENCY: conc } : {}),
					...(tree !== undefined ? { NYCODE_SUBAGENT_TREE: tree } : {}),
				};
				const d = subagentDepth(env);
				expect(Number.isInteger(d) && d >= 0 && d <= 99).toBe(true);
				const m = maxSubagentDepth(env);
				expect(Number.isInteger(m) && m >= 1 && m <= 5).toBe(true);
				const c = parallelConcurrency(env);
				expect(Number.isInteger(c) && c >= 1 && c <= 4).toBe(true);
				const child = childNestingEnv(env);
				expect(child.NYCODE_SUBAGENT_TREE).toMatch(/^[\w-]{1,128}$/);
			}),
			{ numRuns: 50 },
		);
	});
});

describe("respawn/index.ts hardening (U02-EXT35-005)", () => {
	it("falls back to default backoff delays when NYCODE_SUBAGENT_RESPAWN_DELAY_MS is empty or whitespace", () => {
		expect(respawnDelayMs(0, { NYCODE_SUBAGENT_RESPAWN_DELAY_MS: "" })).toBe(20_000);
		expect(respawnDelayMs(1, { NYCODE_SUBAGENT_RESPAWN_DELAY_MS: "   " })).toBe(60_000);
		expect(respawnDelayMs(5, {})).toBe(60_000);
		expect(respawnDelayMs(0, { NYCODE_SUBAGENT_RESPAWN_DELAY_MS: "0" })).toBe(0);
	});
});
