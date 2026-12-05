// Regression tests for S02R4-1: overlapping task claim race across task numbers and processes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fsMod, { mkdtempSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import * as store from "../../../../src/extensions/subagent/fleet/store.ts";
import * as tasks from "../../../../src/extensions/subagent/team/tasks.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env-restoring-tmpdir.ts";

const { tmp } = fleetTestEnv("team-claim-race-");

const rid = (n: number): string => `fg-${n.toString(16).padStart(8, "0")}`;
const rec = (n: number, agent: string) => ({
	v: 1 as const,
	id: rid(n),
	parentId: null,
	depth: 1,
	agent,
	task: `task of ${agent}`,
	background: false,
	state: "running" as const,
	startedAt: n,
	updatedAt: n,
	turns: 0,
	toolCalls: 0,
	tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0 },
	cost: 0,
	ownerPid: process.pid,
});
const self = (n: number, agent: string) => ({ id: rid(n), agent, depth: 1 });
const lead = { id: "main", agent: "lead", depth: 0 };

function makeFleet(): string {
	const dir = mkdtempSync(join(tmp, "fleet-"));
	store.writeRecord(dir, rec(1, "a"));
	store.writeRecord(dir, rec(2, "b"));
	return dir;
}

test("S02R4-1: claim-1.json intercepted while claimTask(t2) completes first leaves exactly one claim", () => {
	const dir = makeFleet();
	assert.equal(tasks.addTask(dir, lead, "api", ["src/api"]).ok, true);
	assert.equal(tasks.addTask(dir, lead, "api tests", ["src/api/test.ts"]).ok, true);

	const real = fsMod.writeFileSync;
	let t2Result: ReturnType<typeof tasks.claimTask> | undefined;

	fsMod.writeFileSync = ((file: fsMod.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (String(file).endsWith("claim-1.json")) {
			fsMod.writeFileSync = real;
			syncBuiltinESMExports();
			t2Result = tasks.claimTask(dir, self(2, "b"), "t2");
		}
		return (real as (...args: unknown[]) => void)(file, ...rest);
	}) as typeof real;
	syncBuiltinESMExports();

	let t1Result: ReturnType<typeof tasks.claimTask>;
	try {
		t1Result = tasks.claimTask(dir, self(1, "a"), "t1");
	} finally {
		fsMod.writeFileSync = real;
		syncBuiltinESMExports();
	}

	assert.ok(t2Result, "nested claimTask(t2) must have run before claim-1.json write");
	const winners = [t1Result, t2Result].filter((r) => r.ok);
	assert.equal(winners.length, 1, `expected exactly one winning claim, got t1=${t1Result.ok}, t2=${t2Result.ok}`);

	const claimed = tasks.listTasks(dir).filter((t) => t.claimedBy !== undefined && !t.done);
	assert.equal(
		claimed.length,
		1,
		`expected exactly one open claim on disk, got ${claimed.map((t) => `${t.id}:${t.claimedBy}`).join(", ")}`,
	);
	assert.equal(t2Result.ok, true);
	assert.equal(t1Result.ok, false);
	if (!t1Result.ok) {
		assert.match(t1Result.error, /file conflict on src\/api: reserved by t2/);
	}
	assert.equal(claimed[0]?.id, "t2");
	assert.equal(claimed[0]?.claimedBy, rid(2));
});

test("S02R4-1: two processes claiming overlapping tasks concurrently yield exactly one winner", async () => {
	const dir = makeFleet();
	assert.equal(tasks.addTask(dir, lead, "api", ["src/api"]).ok, true);
	assert.equal(tasks.addTask(dir, lead, "api tests", ["src/api/test.ts"]).ok, true);

	const script = join(tmp, "overlap-claim.ts");
	const tasksPath = fileURLToPath(new URL("../../../../src/extensions/subagent/team/tasks.ts", import.meta.url));
	writeFileSync(
		script,
		`import { claimTask } from ${JSON.stringify(tasksPath)};\nconst [dir, id, agent, taskId] = process.argv.slice(2);\nconsole.log(claimTask(dir, { id, agent, depth: 1 }, taskId).ok);\n`,
	);

	const run = (id: string, agent: string, taskId: string): Promise<string> =>
		new Promise((resolve) => {
			let out = "";
			const p = spawn(process.execPath, ["--experimental-strip-types", script, dir, id, agent, taskId], {
				stdio: ["ignore", "pipe", "ignore"],
			});
			p.stdout.on("data", (d) => {
				out += d;
			});
			p.on("close", () => resolve(out.trim()));
		});

	const results = await Promise.all([run(rid(1), "a", "t1"), run(rid(2), "b", "t2")]);
	assert.deepEqual(results.sort(), ["false", "true"]);

	const claimed = tasks.listTasks(dir).filter((t) => t.claimedBy !== undefined && !t.done);
	assert.equal(claimed.length, 1);
});
