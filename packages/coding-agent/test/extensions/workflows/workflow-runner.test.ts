import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventBus } from "../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../src/core/extensions/loader.ts";
import { createWorkflowsExtension, discoverProjectWorkflows } from "../../../src/extensions/workflows/index.ts";
import { runDeterministicWorkflow, WorkflowExecutorError } from "../../../src/extensions/workflows/runner.ts";

describe("Deterministic Dynamic Workflows on QuickJS-WASM", () => {
	const tempDirs: string[] = [];

	function makeTempDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("executes phase(), parallel(), pipeline(), log(), and args deterministically and forbids Date.now()/Math.random()", async () => {
		const agentDir = makeTempDir("nycode-wf-basic-");
		const phasesSeen: string[] = [];

		const result = await runDeterministicWorkflow({
			agentDir,
			args: { items: ["alpha", "beta", "gamma"] },
			prefixStaggerMs: 0,
			script: `
				await log("starting workflow");
				const fanout = await phase("analyze", async () => {
					return await parallel(
						args.items.map((item) => () => agent({ prompt: "analyze:" + item })),
						{ maxConcurrency: 2 },
					);
				});
				const summary = await phase("reduce", async () => {
					return await pipeline(
						fanout.map((r) => r.output),
						[
							async (list) => (await agent({ prompt: "join:" + list.join(",") })).output,
							async (joined) => joined.toUpperCase(),
						],
					);
				});
				return summary;
			`,
			executeAgent: async (spec, hooks) => {
				phasesSeen.push(hooks.phasePath);
				hooks.onFirstStreamEvent();
				return { output: `ok(${spec.prompt})`, costUsd: 0.05, aborted: false };
			},
		});

		expect(result.ok).toBe(true);
		expect(result.value).toBe("OK(JOIN:OK(ANALYZE:ALPHA),OK(ANALYZE:BETA),OK(ANALYZE:GAMMA))");
		expect(result.agentsExecuted).toBe(4);
		expect(result.totalCostUsd).toBeCloseTo(0.2, 5);
		expect(result.logs).toEqual(["starting workflow"]);
		expect(phasesSeen).toEqual(["analyze", "analyze", "analyze", "reduce"]);
		expect(fs.statSync(result.journalPath).mode & 0o777).toBe(0o600);

		// Nondeterministic Date.now() fails with DeterministicWorkflowError
		const bad = await runDeterministicWorkflow({
			agentDir,
			script: "return Date.now();",
			executeAgent: async () => ({ output: "", costUsd: 0, aborted: false }),
		});
		expect(bad.ok).toBe(false);
		expect(bad.error?.name).toBe("DeterministicWorkflowError");
	});

	it("replays completed agent() calls from JSONL journal without re-executing them after a mid-run crash", async () => {
		const agentDir = makeTempDir("nycode-wf-replay-");
		const workflowId = "wf-replay-1";
		const script = `
			const a = await agent({ prompt: "step-1" });
			const b = await agent({ prompt: "step-2" });
			const c = await agent({ prompt: "step-3" });
			return [a.output, b.output, c.output];
		`;

		const run1Calls: string[] = [];
		const abortCtrl = new AbortController();
		const first = await runDeterministicWorkflow({
			workflowId,
			agentDir,
			script,
			signal: abortCtrl.signal,
			executeAgent: async (spec) => {
				run1Calls.push(spec.prompt);
				if (spec.prompt === "step-3") {
					abortCtrl.abort(new Error("simulated crash on step 3"));
					throw new Error("simulated crash on step 3");
				}
				return { output: `done:${spec.prompt}`, costUsd: 0.1, aborted: false };
			},
		});
		expect(first.ok).toBe(false);
		expect(run1Calls).toEqual(["step-1", "step-2", "step-3"]);

		// Second run with same workflowId must NOT re-execute step-1 or step-2
		const run2Calls: string[] = [];
		const second = await runDeterministicWorkflow({
			workflowId,
			agentDir,
			script,
			executeAgent: async (spec) => {
				run2Calls.push(spec.prompt);
				return { output: `done:${spec.prompt}`, costUsd: 0.1, aborted: false };
			},
		});
		expect(second.ok).toBe(true);
		expect(second.value).toEqual(["done:step-1", "done:step-2", "done:step-3"]);
		expect(run2Calls).toEqual(["step-3"]);
		expect(second.agentsReplayed).toBe(2);
		expect(second.agentsExecuted).toBe(1);
	});

	it("holds followers in parallel() via PrefixCacheStagger until leader emits first stream event", async () => {
		const agentDir = makeTempDir("nycode-wf-stagger-");
		const timeline: string[] = [];
		let releaseLeaderStream: (() => void) | undefined;
		const leaderGate = new Promise<void>((resolve) => {
			releaseLeaderStream = resolve;
		});

		const runPromise = runDeterministicWorkflow({
			agentDir,
			prefixStaggerMs: 5_000,
			script: `
				return await parallel([
					() => agent({ prompt: "leader" }),
					() => agent({ prompt: "follower-1" }),
					() => agent({ prompt: "follower-2" }),
				]);
			`,
			executeAgent: async (spec, hooks) => {
				timeline.push(`start:${spec.prompt}`);
				if (spec.prompt === "leader") {
					await leaderGate;
					timeline.push("leader:first-stream");
					hooks.onFirstStreamEvent();
				}
				return { output: spec.prompt, costUsd: 0.01, aborted: false };
			},
		});

		// Wait deterministically for the QuickJS worker to start the leader before asserting followers are held.
		const deadline = Date.now() + 3_000;
		while (timeline.length === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 15));
		}
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(timeline).toEqual(["start:leader"]);

		releaseLeaderStream?.();
		const res = await runPromise;
		expect(res.ok).toBe(true);
		expect(timeline[0]).toBe("start:leader");
		expect(timeline[1]).toBe("leader:first-stream");
		expect(timeline.slice(2).sort()).toEqual(["start:follower-1", "start:follower-2"]);
	});

	it("enforces maxBudgetUsd / maxAgents and recovers from stuck agents and 429 rate limits", async () => {
		const agentDir = makeTempDir("nycode-wf-limits-");

		// Budget cap
		const overBudget = await runDeterministicWorkflow({
			agentDir,
			maxBudgetUsd: 0.15,
			script: `
				await agent({ prompt: "one" });
				await agent({ prompt: "two" });
				await agent({ prompt: "three" });
			`,
			executeAgent: async () => ({ output: "ok", costUsd: 0.1, aborted: false }),
		});
		expect(overBudget.ok).toBe(false);
		expect(overBudget.error?.message).toContain("budget exceeded");
		expect(overBudget.agentsExecuted).toBe(2);

		// maxAgents cap
		const overAgents = await runDeterministicWorkflow({
			agentDir,
			maxAgents: 2,
			script: `
				await agent({ prompt: "a1" });
				await agent({ prompt: "a2" });
				await agent({ prompt: "a3" });
			`,
			executeAgent: async () => ({ output: "ok", costUsd: 0.01, aborted: false }),
		});
		expect(overAgents.ok).toBe(false);
		expect(overAgents.error?.message).toContain("agent limit exceeded");

		// Stuck retry + 429 pause/resume
		let calls = 0;
		const pauseDelays: number[] = [];
		const recovered = await runDeterministicWorkflow({
			agentDir,
			script: `return (await agent({ prompt: "flaky" })).output;`,
			waitForRateLimitReset: async (delayMs) => {
				pauseDelays.push(delayMs);
			},
			executeAgent: async () => {
				calls++;
				if (calls === 1) throw new WorkflowExecutorError("stuck", "agent timed out");
				if (calls === 2) throw new WorkflowExecutorError("rate_limit", "429 usage limit", 25);
				return { output: "recovered", costUsd: 0.02, aborted: false };
			},
		});
		expect(recovered.ok).toBe(true);
		expect(recovered.value).toBe("recovered");
		expect(recovered.stuckRetries).toBe(1);
		expect(recovered.rateLimitPauses).toBe(1);
		expect(pauseDelays).toEqual([25]);
	});

	it("registers workflow tool with exposure 'deferred' and restricts .nycode/workflows/*.js discovery to trusted projects", async () => {
		const projectDir = makeTempDir("nycode-wf-discover-");
		const wfDir = path.join(projectDir, ".nycode", "workflows");
		fs.mkdirSync(wfDir, { recursive: true });
		fs.writeFileSync(path.join(wfDir, "audit.js"), 'return "ok";\n', "utf-8");

		expect(discoverProjectWorkflows(projectDir, false)).toEqual([]);
		expect(discoverProjectWorkflows(projectDir, true).map((w) => w.name)).toEqual(["audit"]);

		const runtime = createExtensionRuntime();
		const ext = await loadExtensionFromFactory(
			createWorkflowsExtension({ agentDir: projectDir }),
			projectDir,
			createEventBus(),
			runtime,
			"builtin:workflows",
		);
		const tool = ext.tools.get("workflow")?.definition;
		expect(tool).toBeDefined();
		expect(tool?.exposure).toBe("deferred");
		expect(ext.commands.has("workflow")).toBe(true);
	});
});
