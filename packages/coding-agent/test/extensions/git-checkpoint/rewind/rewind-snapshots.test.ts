import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import * as ckpt from "../../../../src/extensions/git-checkpoint/checkpoints.ts";
import { choice, real, tmp } from "./real-session.ts";

const YES = "Sim, restaurar os arquivos";
// Regression (S02R0-006): steering/follow-up user messages delivered mid-run (without a new
// agent_start/before_agent_start) must still capture a pre-turn snapshot for /rewind.
test("S02R0-006: follow-up/steering dentro da mesma run gera snapshot e permite /rewind", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	writeFileSync(join(s.work, "b.txt"), "b-orig");

	// Turn 1: initial prompt u1 edits a.txt
	s.user("u1", "prompt inicial");
	await s.fire("before_agent_start");
	await s.fire("agent_start");
	await s.fire("turn_start");
	await s.fire("message_start", { message: { role: "user", content: "prompt inicial" } });
	await s.edit("a.txt", "a2");
	await s.fire("turn_end");
	assert.equal(s.appended.length, 1);

	// Turn 2 (same run, no agent_start/before_agent_start): follow-up/steering u2 edits a.txt and b.txt
	await s.fire("turn_start");
	await s.fire("message_start", { message: { role: "user", content: "follow-up" } });
	s.user("u2", "follow-up");
	await s.edit("a.txt", "a3");
	await s.edit("b.txt", "b-new");
	await s.fire("turn_end");
	assert.equal(s.appended.length, 2);
	assert.equal(s.appended[1]?.data.entryId, "u2");

	// Rewind to u2 restores pre-u2 state (a2, b-orig)
	await s.doRewind(0, choice("code"));
	assert.equal(s.read("a.txt"), "a2");
	assert.equal(s.read("b.txt"), "b-orig");

	// Rewind to u1 restores pre-u1 state (a1, b-orig)
	await s.doRewind(1, choice("code"));
	assert.equal(s.read("a.txt"), "a1");
	assert.equal(s.read("b.txt"), "b-orig");
});

// Regression (S02R0-006): session_before_fork must restore baselines of files first edited
// after the target checkpoint, matching /rewind and session_before_tree.
test("S02R0-006: session_before_fork restaura baselines de arquivos editados depois do checkpoint", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a1");
	writeFileSync(join(s.work, "b.txt"), "b-orig");
	await s.run("u1", async () => {
		await s.edit("a.txt", "a2");
	});
	await s.run("u2", async () => {
		await s.edit("b.txt", "b-new");
		await s.edit("a.txt", "a3");
	});
	s.answers.push(YES);
	await s.fire("session_before_fork", { entryId: "u1" });
	assert.equal(s.read("a.txt"), "a1");
	assert.equal(s.read("b.txt"), "b-orig");
	assert.deepEqual(s.notes.at(-1), ["Código restaurado para este ponto", "info"]);

	// Also when u1 itself had an empty snapshot and b.txt was first edited in u2
	const e = await real();
	writeFileSync(join(e.work, "b.txt"), "b-orig");
	await e.run("u1");
	await e.run("u2", async () => {
		await e.edit("b.txt", "b-new");
	});
	e.answers.push(YES);
	await e.fire("session_before_fork", { entryId: "u1" });
	assert.equal(e.read("b.txt"), "b-orig");
	assert.deepEqual(e.notes.at(-1), ["Código restaurado para este ponto", "info"]);
});

test("S02R2-11: firstAdditions não confunde nome de arquivo iniciado por \\x01 com cabeçalho de commit", () => {
	const repo = mkdtempSync(join(tmp, "s02r2-11-"));
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
	git("init", "-q");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	const fakeShort = "\x01deadbeef baseline";
	const fakeFull = `\x01${"a".repeat(40)} baseline`;
	writeFileSync(join(repo, fakeShort), "1");
	writeFileSync(join(repo, fakeFull), "2");
	writeFileSync(join(repo, "normal.txt"), "3");
	git("add", "--all");
	git("commit", "-q", "-m", "checkpoint");
	const realSha = git("rev-parse", "HEAD").trim();

	const log = git(...ckpt.ADDED_FILES_LOG);
	const map = ckpt.firstAdditions(log, new Set());
	assert.deepEqual(map.get(fakeShort), { sha: realSha, baseline: false });
	assert.deepEqual(map.get(fakeFull), { sha: realSha, baseline: false });
	assert.deepEqual(map.get("normal.txt"), { sha: realSha, baseline: false });
});
