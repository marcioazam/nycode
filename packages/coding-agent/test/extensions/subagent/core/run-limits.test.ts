// Foreground runner resource limits: a maxTurns SIGTERM must escalate to SIGKILL for a
// wedged child (the abort path already did), and the child's stdout line buffer plus
// accumulated stderr must stay bounded no matter what the child emits.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import * as runMod from "../../../../src/extensions/subagent/core/run.ts";
import type { SingleResult, SubagentDetails } from "../../../../src/extensions/subagent/core/types.ts";
import * as store from "../../../../src/extensions/subagent/fleet/store.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";
import { getFinalOutput } from "../../../../src/extensions/subagent/render/render.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

const { tmp } = fleetTestEnv("run-limits-");

// The fake child, shaped by FAKE_LIMITS_SHAPE:
// 'ignore-sigterm' emits one assistant turn, then ignores SIGTERM and lives forever (pid in FAKE_PID_FILE);
// 'giant-line' emits one valid event line over 1 MiB (in chunks, so the parent accumulates it across reads),
//   then a small valid line, and exits clean;
// 'noisy-stderr' writes an error line plus 300 KiB of filler to stderr, one valid line to stdout, and exits clean.
const fakeChild = join(tmp, "fake-limits-child.mjs");
writeFileSync(
	fakeChild,
	`import fs from 'node:fs'
const shape = process.env.FAKE_LIMITS_SHAPE || 'clean'
const line = (text) => JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\\n'
if (shape === 'ignore-sigterm') {
	process.on('SIGTERM', () => {})
	process.stdout.write(line('partial'))
	fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid))
	setInterval(() => {}, 1000)
} else if (shape === 'giant-line') {
	const big = JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(1200 * 1024) }] } })
	const half = Math.floor(big.length / 2)
	process.stdout.write(big.slice(0, half))
	setTimeout(() => {
		process.stdout.write(big.slice(half))
		setTimeout(() => {
			process.stdout.write('\\n' + line('after-giant'))
		}, 50)
	}, 50)
} else if (shape === 'noisy-stderr') {
	process.stderr.write('first-error-line\\n')
	process.stderr.write('e'.repeat(300 * 1024))
	process.stdout.write(line('done'))
} else {
	process.stdout.write(line('done'))
}
`,
);

const agent: AgentConfig = {
	name: "fake",
	description: "fake",
	systemPrompt: "x",
	source: "user",
	filePath: join(tmp, "fake.md"),
};
const fakeDetails = (): SubagentDetails => ({}) as unknown as SubagentDetails;

type Rec = { id: string; state: string; pid?: number };

// Same frame as the fleet tests: own fleet directory and argv[1] pointing at the fake child.
async function withFleet(body: () => Promise<void>): Promise<void> {
	delete process.env.NYCODE_SUBAGENT_DEPTH;
	delete process.env.NYCODE_SUBAGENT;
	const dir = store.ensureFleetDir() as string;
	const savedArgv = process.argv[1];
	process.argv[1] = fakeChild;
	try {
		await body();
	} finally {
		process.argv[1] = savedArgv;
		for (const r of store.readRecords(dir) as Rec[]) {
			if (r.pid && r.state === "running")
				try {
					process.kill(-r.pid, "SIGKILL");
				} catch {
					// already gone
				}
		}
		store.removeFleetDir();
	}
}

function startForeground(maxTurns?: number): Promise<SingleResult> {
	return runMod.runSingleAgent({
		defaultCwd: tmp,
		agents: [maxTurns === undefined ? agent : { ...agent, maxTurns }],
		agentName: "fake",
		task: "go",
		makeDetails: fakeDetails,
	});
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error(`timed out after ${timeoutMs}ms`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (isProcessAlive(pid) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	return !isProcessAlive(pid);
}

test("maxTurns SIGTERM escalates to SIGKILL when the child ignores it", async () => {
	await withFleet(async () => {
		const pidFile = join(tmp, "ignore-sigterm.pid");
		process.env.FAKE_LIMITS_SHAPE = "ignore-sigterm";
		process.env.FAKE_PID_FILE = pidFile;
		const result = startForeground(1);

		// The pid file is the fixture's last step: the SIGTERM handler is installed and the first
		// (cap-reaching) turn is already out, so the parent's SIGTERM lands within milliseconds.
		await waitFor(() => existsSync(pidFile), 3000);
		const pid = Number(readFileSync(pidFile, "utf8"));
		// The abort path's grace is 5s; without escalation the wedged child never dies.
		const exited = await waitForProcessExit(pid, 8000);
		if (!exited) {
			try {
				process.kill(-pid, "SIGKILL");
			} catch {
				// already gone
			}
		}
		const res = await result;

		assert.equal(exited, true, "a child ignoring the maxTurns SIGTERM must be SIGKILLed within the grace");
		assert.equal(res.partial, true);
	});
});

test("an oversized newline-free line is dropped without losing the lines after it", async () => {
	await withFleet(async () => {
		process.env.FAKE_LIMITS_SHAPE = "giant-line";
		const res = await startForeground();

		assert.equal(res.exitCode, 0);
		const assistants = res.messages.filter((m) => m.role === "assistant");
		assert.equal(assistants.length, 1, "the over-1-MiB line must be dropped rather than accumulated and parsed");
		assert.match(getFinalOutput(res.messages), /after-giant/, "the lines after the giant one survive");
	});
});

test("stderr accumulation is capped, keeping the start and noting the truncation", async () => {
	await withFleet(async () => {
		process.env.FAKE_LIMITS_SHAPE = "noisy-stderr";
		const res = await startForeground();

		assert.equal(res.exitCode, 0);
		assert.ok(res.stderr.startsWith("first-error-line"), "the start of stderr is where the cause is");
		assert.ok(
			res.stderr.length < 300 * 1024,
			`stderr must be bounded, got ${res.stderr.length} chars of a 300 KiB flood`,
		);
		assert.match(res.stderr, /truncated/);
	});
});
