// W4 U2 (gap G2): file checkpointing stays off in a session without UI (print/json/rpc `-p`)
// unless an explicit opt-in (NYCODE_ENABLE_SDK_FILE_CHECKPOINTING=1 or fileCheckpointingEnabled: true).
// W4 U3 (gap G3): every git of the shadow repo runs with a 30 s timeout; a git killed on
// timeout turns checkpointing off for the session with a single warning.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import type { ExecResult } from "../../../../src/core/extensions/types.ts";
import { GIT_TIMEOUT_MS, ShadowRepo } from "../../../../src/extensions/git-checkpoint/shadow.ts";
import { real } from "./real-session.ts";

test("U2: a session without UI spawns no git at startup and records no checkpoint", async () => {
	const s = await real({ hasUI: false });
	assert.equal(s.execs.length, 0, "no git at session_start");
	writeFileSync(join(s.work, "a.txt"), "a0");
	await s.run("u1", async () => s.edit("a.txt", "a1"));
	await s.fire("agent_end");
	assert.equal(s.execs.length, 0, "no git during the run either");
	assert.equal(s.appended.length, 0);
});

test("U2: an interactive session still creates the shadow repo at startup", async () => {
	const s = await real();
	assert.ok(s.execs.length > 0, "interactive sessions keep the checkpointing default");
});

test("U2: NYCODE_ENABLE_SDK_FILE_CHECKPOINTING=1 opts a headless session in", async () => {
	process.env.NYCODE_ENABLE_SDK_FILE_CHECKPOINTING = "1";
	try {
		const s = await real({ hasUI: false });
		assert.ok(s.execs.length > 0, "shadow repo created with the env opt-in");
		writeFileSync(join(s.work, "a.txt"), "a0");
		await s.run("u1", async () => s.edit("a.txt", "a1"));
		assert.equal(s.appended.length, 1);
	} finally {
		delete process.env.NYCODE_ENABLE_SDK_FILE_CHECKPOINTING;
	}
});

test("U2: fileCheckpointingEnabled true in settings opts a headless session in", async () => {
	const s = await real({ hasUI: false, settings: { fileCheckpointingEnabled: true } });
	assert.ok(s.execs.length > 0, "shadow repo created with the setting opt-in");
});

test("U2: fileCheckpointingEnabled false still wins over the env opt-in", async () => {
	process.env.NYCODE_ENABLE_SDK_FILE_CHECKPOINTING = "1";
	try {
		const s = await real({ hasUI: false, settings: { fileCheckpointingEnabled: false } });
		assert.equal(s.execs.length, 0);
	} finally {
		delete process.env.NYCODE_ENABLE_SDK_FILE_CHECKPOINTING;
	}
});

test("U3: every shadow git exec carries the 30 s timeout", async () => {
	let seen: number | undefined;
	const shadow = new ShadowRepo({
		exec: async (_cmd, _args, o) => {
			seen = o?.timeout;
			return { stdout: "", stderr: "", code: 0, killed: false, truncated: false };
		},
	});
	shadow.workTree = "/tmp";
	shadow.shadowDir = "/tmp/shadow-timeout-test";
	await shadow.gitShadow(["status", "--porcelain"]);
	assert.equal(seen, GIT_TIMEOUT_MS);
	assert.equal(GIT_TIMEOUT_MS, 30_000);
});

test("U3: a git killed on timeout disables the shadow and warns once", async () => {
	let calls = 0;
	const shadow = new ShadowRepo({
		exec: async (): Promise<ExecResult> => {
			calls++;
			return { stdout: "", stderr: "", code: 1, killed: true, truncated: false };
		},
	});
	shadow.workTree = "/tmp";
	shadow.shadowDir = "/tmp/shadow-timeout-test";
	let warned = 0;
	shadow.onDisabled = () => {
		warned++;
	};
	const first = await shadow.gitShadow(["status"]);
	assert.equal(first.killed, true);
	const second = await shadow.gitShadow(["status"]);
	assert.equal(second.killed, false, "later calls short-circuit without spawning git");
	assert.notEqual(second.code, 0);
	assert.equal(calls, 1, "no second git process");
	assert.equal(warned, 1, "one warning");
	assert.equal(shadow.disabled, true);
});

test("U3: a session whose git hangs turns checkpointing off with one warning and no more git", async () => {
	const s = await real({ fail: () => ({ code: 1, killed: true }) });
	const warnings = s.notes.filter(([m, l]) => l === "warning" && m.includes("Checkpoints desligados"));
	assert.equal(warnings.length, 1, "one warning for the whole session");
	const afterStart = s.execs.length;
	writeFileSync(join(s.work, "a.txt"), "a0");
	await s.run("u1", async () => s.edit("a.txt", "a1"));
	await s.fire("agent_end");
	assert.equal(s.execs.length, afterStart, "no git process after the timeout");
	assert.equal(s.appended.length, 0, "no checkpoints recorded");
});
