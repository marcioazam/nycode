// Audit 31: every blocking Stop reason reaches the model, `${path}` keeps its type, and oversized hook context spills.
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { capHookContext, combinedStopBlock } from "../../../../src/extensions/claude-hooks/decisions.ts";
import { createConcurrencyLimit, substituteInputPaths } from "../../../../src/extensions/claude-hooks/runners.ts";

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("Stop hooks", () => {
	it("combine every blocking reason into one continuation", () => {
		expect(
			combinedStopBlock([
				{ block: true, reason: "tests fail" },
				{ block: false },
				{ block: true, reason: "lint fails" },
			]),
		).toEqual({ block: true, reason: "tests fail\n\nlint fails" });
	});

	it("stay stopped when any hook asked to stop, and pass when none blocks", () => {
		expect(
			combinedStopBlock([
				{ block: true, reason: "x" },
				{ block: false, stop: true },
			]),
		).toBeUndefined();
		expect(combinedStopBlock([{ block: false }])).toBeUndefined();
	});
});

// Built at runtime: a literal `${...}` in a string trips biome's noTemplateCurlyInString.
const ref = (path: string): string => `$${"{"}${path}}`;

describe("mcp_tool input substitution", () => {
	it("keeps the type of a value that is a whole path reference and interpolates inside strings", () => {
		const payload = { tool_input: { line: 42, flags: [1, 2], path: "a.ts" } };
		expect(
			substituteInputPaths(
				{
					line: ref("tool_input.line"),
					flags: ref("tool_input.flags"),
					at: `${ref("tool_input.path")}:${ref("tool_input.line")}`,
				},
				payload,
			),
		).toEqual({ line: 42, flags: [1, 2], at: "a.ts:42" });
	});

	it("does not traverse inherited prototype keys (U02-EXT26-013)", () => {
		const protoRef = ref("constructor.name");
		const toStrRef = ref("toString");
		expect(substituteInputPaths({ proto: protoRef, toStr: toStrRef }, { a: 1 })).toEqual({
			proto: protoRef,
			toStr: toStrRef,
		});
	});
});

describe("hook context spill", () => {
	it("is off by default", () => {
		const big = "x".repeat(50_000);
		expect(capHookContext(big)).toBe(big);
	});

	it("keeps a head and tail preview and writes the whole output to a file under NYCODE_HOOK_OUTPUT_SPILL=1", () => {
		vi.stubEnv("NYCODE_HOOK_OUTPUT_SPILL", "1");
		const big = `HEAD${"x".repeat(50_000)}TAIL`;
		const capped = capHookContext(big);
		expect(capped.length).toBeLessThan(12_000);
		expect(capped.startsWith("HEAD")).toBe(true);
		expect(capped).toContain("TAIL");
		const file = /full output: (\S+)\]/.exec(capped)?.[1];
		expect(file && existsSync(file)).toBe(true);
		expect(readFileSync(file ?? "", "utf8")).toBe(big);
		expect(capHookContext("small")).toBe("small");
	});
});

describe("background hook concurrency", () => {
	it("runs at most the limit at once and starts queued tasks in order", async () => {
		const limit = createConcurrencyLimit(2);
		let running = 0;
		let peak = 0;
		const order: number[] = [];
		const releases: Array<() => void> = [];
		const tasks = [0, 1, 2, 3].map((n) =>
			limit(async () => {
				running++;
				peak = Math.max(peak, running);
				order.push(n);
				await new Promise<void>((resolve) => releases.push(resolve));
				running--;
			}),
		);
		await vi.waitFor(() => expect(releases).toHaveLength(2));
		while (releases.length > 0) {
			releases.shift()?.();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		await Promise.all(tasks);
		expect(peak).toBe(2);
		expect(order).toEqual([0, 1, 2, 3]);
	});

	it("clamps non-positive limits to 1 instead of deadlocking (U02-EXT26-013)", async () => {
		const limit = createConcurrencyLimit(0);
		expect(await limit(async () => "ran")).toBe("ran");
	});
});
