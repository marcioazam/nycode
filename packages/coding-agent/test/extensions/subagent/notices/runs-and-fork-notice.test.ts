// Texts of the fork notice (audit finding 18) and of the post-compaction subagents checkpoint (finding 21).
import { describe, expect, it } from "vitest";
import type { ActiveRun } from "../../../../src/extensions/subagent/checkpoint/active-runs.ts";
import { buildRunsCheckpoint } from "../../../../src/extensions/subagent/checkpoint/runs-checkpoint.ts";
import { buildForkNotice } from "../../../../src/extensions/subagent/fork/fork-notice.ts";

const run = (n: number, task = `task ${n}`): ActiveRun => ({ id: `bg-${n}`, agent: "worker", task });
const requireText = (value: string | undefined): string => {
	expect(value).toBeDefined();
	if (value === undefined) throw new Error("expected defined string");
	return value;
};

describe("buildRunsCheckpoint", () => {
	it("is undefined without active runs", () => {
		expect(buildRunsCheckpoint([])).toBeUndefined();
	});

	it("lists id, agent, state and task, and says the list is newer than the summary", () => {
		const text = requireText(buildRunsCheckpoint([run(1), run(2)]));
		expect(text).toContain("- bg-1 · worker · running · task 1");
		expect(text).toContain("- bg-2 · worker · running · task 2");
		expect(text).toMatch(/newer than the compaction summary/);
	});

	it("cuts a long task at 120 characters on one line", () => {
		const text = requireText(buildRunsCheckpoint([run(1, `line one\n${"x".repeat(300)}`)]));
		const line = requireText(text.split("\n").find((l) => l.startsWith("- bg-1")));
		expect(line).not.toContain("\n");
		expect(line.endsWith("…")).toBe(true);
		expect(line.length).toBeLessThan("- bg-1 · worker · running · ".length + 121);
	});

	it("lists at most 20 runs and counts the rest", () => {
		const text = requireText(buildRunsCheckpoint(Array.from({ length: 23 }, (_, i) => run(i + 1))));
		expect(text.match(/^- bg-/gm)).toHaveLength(20);
		expect(text).toContain("- … and 3 more");
		expect(text).not.toContain("bg-21 ");
	});
});

describe("buildForkNotice", () => {
	it("is undefined without active runs", () => {
		expect(buildForkNotice([])).toBeUndefined();
	});

	it("names the ids and the shared-workspace caveat", () => {
		const one = requireText(buildForkNotice([run(1)]));
		expect(one).toContain("1 subagent run is still working");
		expect(one).toContain("bg-1");
		const two = requireText(buildForkNotice([run(1), run(2)]));
		expect(two).toContain("2 subagent runs are still working");
		expect(two).toContain("bg-1, bg-2");
		expect(two).toMatch(/shared with the original session/);
	});
});
