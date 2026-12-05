import type { AssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goalExitCode, goalResultFromMessages } from "../../../src/core/goal/result.ts";
import { runPrintMode } from "../../../src/modes/print-mode.ts";

type Details = { kind: string; cause?: string; turn?: number; summary?: { iterations: number } };

const goalMessage = (details: Details) => ({
	role: "custom" as const,
	customType: "goal",
	content: details.kind,
	display: true,
	details,
	timestamp: 0,
});

function assistant(stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "done" }],
		api: "openai-responses",
		provider: "openai",
		model: "m",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: 0,
	};
}

async function run(produced: unknown[], mode: "text" | "json"): Promise<{ code: number; lines: string[] }> {
	const lines: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array, ...rest: unknown[]) => {
		lines.push(...String(chunk).split("\n").filter(Boolean));
		const done = rest.find((arg) => typeof arg === "function") as (() => void) | undefined;
		done?.();
		return true;
	}) as typeof process.stdout.write);
	const messages: unknown[] = [];
	const session = {
		sessionManager: { getHeader: () => undefined },
		agent: { waitForIdle: async () => {}, subscribe: vi.fn(() => () => {}) },
		state: { messages },
		extensionRunner: { hasHandlers: () => false, emit: vi.fn(async () => {}) },
		bindExtensions: vi.fn(async () => {}),
		subscribe: vi.fn(() => () => {}),
		// The run's own prompt is what produces the goal's transcript messages.
		prompt: vi.fn(async () => {
			messages.push(...produced);
		}),
		reload: vi.fn(async () => {}),
	};
	const host = { session, dispose: vi.fn(async () => {}), setRebindSession: vi.fn() };
	const code = await runPrintMode(host as unknown as Parameters<typeof runPrintMode>[0], {
		mode,
		initialMessage: "/goal ship it",
	});
	return { code, lines };
}

afterEach(() => vi.restoreAllMocks());

describe("goal result of a print-mode run", () => {
	it("reads the last goal outcome from the transcript", () => {
		expect(goalResultFromMessages([assistant()])).toBeUndefined();
		expect(goalResultFromMessages([goalMessage({ kind: "cleared" })])).toBeUndefined();
		expect(goalResultFromMessages([goalMessage({ kind: "achieved", summary: { iterations: 4 } })])).toEqual({
			state: "met",
			iterations: 4,
		});
		expect(
			goalResultFromMessages([goalMessage({ kind: "failed", cause: "budget", summary: { iterations: 2 } })]),
		).toEqual({ state: "budget", iterations: 2 });
		// A failure without a cause is the evaluator's "impossible" verdict.
		expect(goalResultFromMessages([goalMessage({ kind: "failed", summary: { iterations: 1 } })])?.state).toBe(
			"impossible",
		);
		// Set and still unresolved: paused, counting the not-met turns since.
		expect(
			goalResultFromMessages([
				goalMessage({ kind: "achieved", summary: { iterations: 9 } }),
				goalMessage({ kind: "set" }),
				goalMessage({ kind: "not_met", turn: 3 }),
			]),
		).toEqual({ state: "paused", iterations: 3 });
	});

	it("maps met to 0, impossible to 3, budget to 6 and leaves paused alone", () => {
		expect(goalExitCode({ state: "met", iterations: 1 })).toBe(0);
		expect(goalExitCode({ state: "impossible", iterations: 1 })).toBe(3);
		expect(goalExitCode({ state: "budget", iterations: 1 })).toBe(6);
		expect(goalExitCode({ state: "paused", iterations: 1 })).toBe(0);
	});

	it("exits 0, 3 or 6 and prints the JSON line only in --mode json", async () => {
		const met = [goalMessage({ kind: "achieved", summary: { iterations: 2 } }), assistant()];
		const impossible = [goalMessage({ kind: "failed", summary: { iterations: 2 } }), assistant()];
		const budget = [goalMessage({ kind: "failed", cause: "budget", summary: { iterations: 5 } }), assistant()];
		expect((await run(met, "text")).code).toBe(0);
		expect((await run(impossible, "text")).code).toBe(3);
		expect((await run(budget, "text")).code).toBe(6);

		const json = await run(impossible, "json");
		expect(json.code).toBe(3);
		expect(JSON.parse(json.lines.at(-1) ?? "")).toEqual({ type: "goal_result", state: "impossible", iterations: 2 });
		const text = await run(impossible, "text");
		expect(text.lines.some((line) => line.includes("goal_result"))).toBe(false);
	});

	it("keeps a real failure's exit code and a run with no goal untouched", async () => {
		expect((await run([goalMessage({ kind: "failed" }), assistant("error")], "text")).code).toBe(1);
		const plain = await run([assistant()], "json");
		expect(plain.code).toBe(0);
		expect(plain.lines.some((line) => line.includes("goal_result"))).toBe(false);
	});
});
