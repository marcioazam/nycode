// Max-turns summary step (audit finding 10, experimental.subagentMaxTurnsSummary): the child-side logic of
// core/subagent/max-turns-summary.ts, the env the parent builds, and the N+1 kill limit in the foreground and background paths.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentContext } from "@nycode/agent-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import {
	createMaxTurnsSummary,
	MAX_TURNS_ENV,
	MAX_TURNS_SUMMARY_ENV,
	TOOLS_DISABLED_REASON,
} from "../../../../src/core/subagent/max-turns-summary.ts";
import { runSingleAgent } from "../../../../src/extensions/subagent/core/run.ts";
import type { SubagentDetails } from "../../../../src/extensions/subagent/core/types.ts";
import { childRunEnv, configureChildEnv, turnKillLimit } from "../../../../src/extensions/subagent/env/child-env.ts";
import type { BackgroundRun } from "../../../../src/extensions/subagent/fleet/background.ts";
import { startBackgroundRun } from "../../../../src/extensions/subagent/fleet/background.ts";
import * as store from "../../../../src/extensions/subagent/fleet/store.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";
import { getFinalOutput } from "../../../../src/extensions/subagent/render/render.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

const { tmp } = fleetTestEnv("max-turns-summary-");

const context: AgentContext = { messages: [{ role: "user", content: "task", timestamp: 1 }] };

describe("createMaxTurnsSummary (child side)", () => {
	it("is absent unless the parent asked for it with a valid limit", () => {
		expect(createMaxTurnsSummary({})).toBeUndefined();
		expect(createMaxTurnsSummary({ [MAX_TURNS_ENV]: "3" })).toBeUndefined();
		expect(createMaxTurnsSummary({ [MAX_TURNS_SUMMARY_ENV]: "1" })).toBeUndefined();
		expect(createMaxTurnsSummary({ [MAX_TURNS_ENV]: "0", [MAX_TURNS_SUMMARY_ENV]: "1" })).toBeUndefined();
		expect(createMaxTurnsSummary({ [MAX_TURNS_ENV]: "two", [MAX_TURNS_SUMMARY_ENV]: "1" })).toBeUndefined();
		// An empty value is how a summarizing child switches the step off for its own children.
		expect(createMaxTurnsSummary({ [MAX_TURNS_ENV]: "", [MAX_TURNS_SUMMARY_ENV]: "" })).toBeUndefined();
	});

	it("leaves turns 1..N alone and makes turn N+1 a tool-less summary turn", () => {
		const summary = createMaxTurnsSummary({ [MAX_TURNS_ENV]: "2", [MAX_TURNS_SUMMARY_ENV]: "1" });
		expect(summary?.prepare(context, "off")).toBeUndefined();
		expect(summary?.guard()).toBeUndefined();
		expect(summary?.prepare(context, "off")).toBeUndefined();
		expect(summary?.guard()).toBeUndefined();
		const update = summary?.prepare(context, "off");
		expect(update?.toolChoice).toBe("none");
		const added = update?.context.messages.at(-1);
		expect(added).toMatchObject({ role: "user" });
		expect(String((added as { content: string }).content)).toMatch(/Done:[\s\S]*Pending:[\s\S]*Next steps:/);
		expect(update?.context.messages).toHaveLength(context.messages.length + 1);
		expect(context.messages).toHaveLength(1);
		expect(summary?.guard()).toEqual({ block: true, reason: TOOLS_DISABLED_REASON });
	});

	it("keeps blocking tool calls in a later turn", () => {
		const summary = createMaxTurnsSummary({ [MAX_TURNS_ENV]: "1", [MAX_TURNS_SUMMARY_ENV]: "1" });
		summary?.prepare(context, "off");
		summary?.prepare(context, "off");
		const retry = summary?.prepare(context, "off");
		expect(retry?.toolChoice).toBe("none");
		expect(summary?.guard()?.block).toBe(true);
	});

	it("omits toolChoice with thinking on (Anthropic rejects it) and relies on the guard", () => {
		const summary = createMaxTurnsSummary({ [MAX_TURNS_ENV]: "1", [MAX_TURNS_SUMMARY_ENV]: "1" });
		summary?.prepare(context, "high");
		const update = summary?.prepare(context, "high");
		expect(update?.context.messages).toHaveLength(2);
		expect(update).not.toHaveProperty("toolChoice");
		expect(summary?.guard()?.block).toBe(true);
	});
});

const agent = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
	name: "fake",
	description: "fake",
	systemPrompt: "x",
	source: "user",
	filePath: join(tmp, "fake.md"),
	...extra,
});

function configure(settings: object = {}): void {
	configureChildEnv({ getSettings: () => settings } as unknown as ExtensionAPI, {
		getSessionId: () => "parent-session",
	});
}

beforeEach(() => {
	vi.stubEnv("NYCODE_EXP_MAXTURNS_SUMMARY", "");
	configure();
});
afterEach(() => vi.unstubAllEnvs());

describe("parent env and kill limit", () => {
	it("adds nothing and keeps the kill limit at maxTurns with the flag and the frontmatter off", () => {
		expect(childRunEnv(agent({ maxTurns: 4 }))).toEqual({});
		expect(turnKillLimit(agent({ maxTurns: 4 }))).toBe(4);
		expect(turnKillLimit(agent())).toBeUndefined();
	});

	it("turns on with the setting, the env variable or the agent's own frontmatter", () => {
		const capped = agent({ maxTurns: 4 });
		const expected = { [MAX_TURNS_ENV]: "4", [MAX_TURNS_SUMMARY_ENV]: "1" };
		configure({ experimental: { subagentMaxTurnsSummary: true } });
		expect(childRunEnv(capped)).toEqual(expected);
		expect(turnKillLimit(capped)).toBe(5);
		configure();
		vi.stubEnv("NYCODE_EXP_MAXTURNS_SUMMARY", "1");
		expect(childRunEnv(capped)).toEqual(expected);
		vi.stubEnv("NYCODE_EXP_MAXTURNS_SUMMARY", "");
		const own = agent({ maxTurns: 4, summarizeOnMaxTurns: true });
		expect(childRunEnv(own)).toEqual(expected);
		expect(turnKillLimit(own)).toBe(5);
	});

	it("does nothing for an agent without maxTurns, even with the flag on", () => {
		configure({ experimental: { subagentMaxTurnsSummary: true } });
		expect(childRunEnv(agent())).toEqual({});
		expect(childRunEnv(agent({ summarizeOnMaxTurns: true }))).toEqual({});
		expect(turnKillLimit(agent({ summarizeOnMaxTurns: true }))).toBeUndefined();
	});

	it("blanks an inherited cap so a grandchild without one does not summarize early", () => {
		vi.stubEnv(MAX_TURNS_ENV, "4");
		vi.stubEnv(MAX_TURNS_SUMMARY_ENV, "1");
		expect(childRunEnv(agent())).toEqual({ [MAX_TURNS_ENV]: "", [MAX_TURNS_SUMMARY_ENV]: "" });
		expect(childRunEnv(agent({ maxTurns: 2, summarizeOnMaxTurns: true }))).toEqual({
			[MAX_TURNS_ENV]: "2",
			[MAX_TURNS_SUMMARY_ENV]: "1",
		});
	});
});

// The fake child records its env, writes two turns at once and a third (the summary) 400 ms later. A parent that
// ends the run after turn 2 never sees the third.
const fakeChild = join(tmp, "fake-child.mjs");
writeFileSync(
	fakeChild,
	`import { writeFileSync } from 'node:fs'
writeFileSync(process.env.FAKE_ENV_OUT, JSON.stringify(process.env))
const turn = (text) => JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\\n'
process.stdout.write(turn('turn-1') + turn('turn-2'))
setTimeout(() => process.stdout.write(turn('summary-text')), 400)
setInterval(() => {}, 1000)
`,
);
const envOut = join(tmp, "child-env.json");
const fakeDetails = (): SubagentDetails => ({}) as unknown as SubagentDetails;

async function withFleet(body: () => Promise<void>): Promise<void> {
	delete process.env.NYCODE_SUBAGENT_DEPTH;
	delete process.env.NYCODE_SUBAGENT;
	process.env.FAKE_ENV_OUT = envOut;
	store.ensureFleetDir();
	const savedArgv = process.argv[1];
	process.argv[1] = fakeChild;
	try {
		await body();
	} finally {
		process.argv[1] = savedArgv;
		delete process.env.FAKE_ENV_OUT;
		store.removeFleetDir();
	}
}

const childEnv = (): Record<string, string> => JSON.parse(readFileSync(envOut, "utf8"));
const runForeground = (config: AgentConfig) =>
	runSingleAgent({ defaultCwd: tmp, agents: [config], agentName: "fake", task: "go", makeDetails: fakeDetails });

describe("foreground run", () => {
	it("ends at turn N+1 with the summary on, and hands the child its cap", async () => {
		configure({ experimental: { subagentMaxTurnsSummary: true } });
		await withFleet(async () => {
			const result = await runForeground(agent({ maxTurns: 2 }));
			expect(result.partial).toBe(true);
			expect(getFinalOutput(result.messages)).toContain("summary-text");
			expect(childEnv()).toMatchObject({ [MAX_TURNS_ENV]: "2", [MAX_TURNS_SUMMARY_ENV]: "1" });
		});
	});

	it("ends at turn N as before with everything off, and passes no cap", async () => {
		await withFleet(async () => {
			const result = await runForeground(agent({ maxTurns: 2 }));
			expect(result.partial).toBe(true);
			expect(getFinalOutput(result.messages)).not.toContain("summary-text");
			expect(childEnv()[MAX_TURNS_SUMMARY_ENV]).toBeUndefined();
		});
	});

	it("honors the agent's own summarizeOnMaxTurns without the flag", async () => {
		await withFleet(async () => {
			const result = await runForeground(agent({ maxTurns: 2, summarizeOnMaxTurns: true }));
			expect(getFinalOutput(result.messages)).toContain("summary-text");
		});
	});
});

describe("background run", () => {
	const finish = (maxTurns: number): Promise<BackgroundRun> =>
		new Promise((resolve) => {
			startBackgroundRun(
				"fake",
				"go",
				{ command: process.execPath, args: [fakeChild], cwd: tmp, maxTurns },
				resolve,
			);
		});

	it("uses the kill limit it is given: N ends before the summary turn, N+1 keeps it", async () => {
		await withFleet(async () => {
			expect((await finish(turnKillLimit(agent({ maxTurns: 2 })) as number)).output).not.toContain("summary-text");
			configure({ experimental: { subagentMaxTurnsSummary: true } });
			const summarized = await finish(turnKillLimit(agent({ maxTurns: 2 })) as number);
			expect(summarized.output).toContain("summary-text");
			expect(summarized.partial).toBe(true);
			expect(existsSync(envOut)).toBe(true);
		});
	});
});
