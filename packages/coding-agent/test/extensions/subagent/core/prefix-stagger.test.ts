import { describe, expect, it } from "vitest";
import {
	DEFAULT_PREFIX_STAGGER_MS,
	mapWithConcurrencyAndPrefixStagger,
	resolvePrefixStaggerMs,
} from "../../../../src/extensions/subagent/core/concurrency.ts";
import { runSingleAgent } from "../../../../src/extensions/subagent/core/run.ts";

describe("subagent prefix stagger", () => {
	it("resolves NYCODE_SUBAGENT_PREFIX_STAGGER_MS with default 5000 and 0 to disable", () => {
		expect(resolvePrefixStaggerMs({})).toBe(DEFAULT_PREFIX_STAGGER_MS);
		expect(resolvePrefixStaggerMs({ NYCODE_SUBAGENT_PREFIX_STAGGER_MS: "" })).toBe(DEFAULT_PREFIX_STAGGER_MS);
		expect(resolvePrefixStaggerMs({ NYCODE_SUBAGENT_PREFIX_STAGGER_MS: "0" })).toBe(0);
		expect(resolvePrefixStaggerMs({ NYCODE_SUBAGENT_PREFIX_STAGGER_MS: "2500" })).toBe(2500);
		expect(resolvePrefixStaggerMs({ NYCODE_SUBAGENT_PREFIX_STAGGER_MS: "-1" })).toBe(DEFAULT_PREFIX_STAGGER_MS);
		expect(resolvePrefixStaggerMs({ NYCODE_SUBAGENT_PREFIX_STAGGER_MS: "abc" })).toBe(DEFAULT_PREFIX_STAGGER_MS);
	});

	it("starts leader immediately and releases same-group followers upon onFirstResponse", async () => {
		const started: number[] = [];
		let releaseLeader!: () => void;
		let finishLeader!: () => void;
		const leaderStarted = new Promise<void>((resolve) => {
			releaseLeader = resolve;
		});
		const leaderDone = new Promise<void>((resolve) => {
			finishLeader = resolve;
		});

		let leaderCallback!: () => void;
		const runPromise = mapWithConcurrencyAndPrefixStagger(
			["Explore", "Explore", "Explore"],
			3,
			(agent) => `${agent}:sonnet:high:/repo`,
			5_000,
			async (_agent, index, { onFirstResponse }) => {
				started.push(index);
				if (index === 0) {
					leaderCallback = onFirstResponse;
					releaseLeader();
					await leaderDone;
				}
				return index;
			},
		);

		await leaderStarted;
		await new Promise((r) => setTimeout(r, 25));
		// Only the leader has started while waiting for its first response.
		expect(started).toEqual([0]);

		// Leader emits message_start -> followers release immediately, before leader finishes!
		leaderCallback();
		await new Promise((r) => setTimeout(r, 25));
		expect(started.sort((a, b) => a - b)).toEqual([0, 1, 2]);

		finishLeader();
		expect(await runPromise).toEqual([0, 1, 2]);
	});

	it("does not block distinct prefix groups on each other", async () => {
		const started: string[] = [];
		let finishLeaders!: () => void;
		const gate = new Promise<void>((resolve) => {
			finishLeaders = resolve;
		});

		const runPromise = mapWithConcurrencyAndPrefixStagger(
			[
				{ id: "a0", group: "Explore:sonnet::/repo" },
				{ id: "a1", group: "Explore:sonnet::/repo" },
				{ id: "b0", group: "general:sonnet::/repo" },
			],
			3,
			(item) => item.group,
			5_000,
			async (item) => {
				started.push(item.id);
				if (item.id === "a0" || item.id === "b0") await gate;
				return item.id;
			},
		);

		await new Promise((r) => setTimeout(r, 25));
		expect(started.sort()).toEqual(["a0", "b0"]);

		finishLeaders();
		expect(await runPromise).toEqual(["a0", "a1", "b0"]);
	});

	it("releases followers after staggerMs timeout if leader does not respond in time", async () => {
		const started: number[] = [];
		let finishLeader!: () => void;
		const leaderDone = new Promise<void>((resolve) => {
			finishLeader = resolve;
		});

		const runPromise = mapWithConcurrencyAndPrefixStagger(
			[0, 1],
			2,
			() => "Explore:sonnet::/repo",
			40,
			async (_item, index) => {
				started.push(index);
				if (index === 0) await leaderDone;
				return index;
			},
		);

		await new Promise((r) => setTimeout(r, 15));
		expect(started).toEqual([0]);
		await new Promise((r) => setTimeout(r, 50));
		expect(started).toEqual([0, 1]);

		finishLeader();
		expect(await runPromise).toEqual([0, 1]);
	});

	it("releases followers immediately if leader exits early without calling onFirstResponse", async () => {
		const started: number[] = [];
		const results = await mapWithConcurrencyAndPrefixStagger(
			[0, 1],
			2,
			() => "Explore:sonnet::/repo",
			5_000,
			async (_item, index) => {
				started.push(index);
				return index;
			},
		);
		expect(started).toEqual([0, 1]);
		expect(results).toEqual([0, 1]);
	});

	it("disables stagger completely when staggerMs is 0", async () => {
		const started: number[] = [];
		let finishAll!: () => void;
		const gate = new Promise<void>((resolve) => {
			finishAll = resolve;
		});

		const runPromise = mapWithConcurrencyAndPrefixStagger(
			[0, 1, 2],
			3,
			() => "Explore:sonnet::/repo",
			0,
			async (_item, index) => {
				started.push(index);
				await gate;
				return index;
			},
		);

		await new Promise((r) => setTimeout(r, 20));
		expect(started.sort((a, b) => a - b)).toEqual([0, 1, 2]);
		finishAll();
		expect(await runPromise).toEqual([0, 1, 2]);
	});

	it("releases waiting followers immediately when AbortSignal fires", async () => {
		const controller = new AbortController();
		const started: number[] = [];
		let finishLeader!: () => void;
		const leaderDone = new Promise<void>((resolve) => {
			finishLeader = resolve;
		});

		const runPromise = mapWithConcurrencyAndPrefixStagger(
			[0, 1],
			2,
			() => "Explore:sonnet::/repo",
			5_000,
			async (_item, index) => {
				started.push(index);
				if (index === 0) await leaderDone;
				return index;
			},
			controller.signal,
		);

		await new Promise((r) => setTimeout(r, 20));
		expect(started).toEqual([0]);
		controller.abort();
		await new Promise((r) => setTimeout(r, 20));
		expect(started).toEqual([0, 1]);

		finishLeader();
		expect(await runPromise).toEqual([0, 1]);
	});

	it("invokes onFirstResponse once in runSingleAgent when child exits early (unknown agent)", async () => {
		let count = 0;
		const result = await runSingleAgent({
			defaultCwd: process.cwd(),
			agents: [],
			agentName: "nonexistent",
			task: "probe",
			makeDetails: (results) => ({ mode: "parallel", agentScope: "user", projectAgentsDir: null, results }),
			onFirstResponse: () => {
				count++;
			},
		});
		expect(result.exitCode).toBe(1);
		expect(count).toBe(1);
	});
});
