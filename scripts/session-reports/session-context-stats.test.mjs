import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = resolve(fileURLToPath(new URL("./session-context-stats.mjs", import.meta.url)));

function runStats(args, env, cwd) {
	const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
		cwd,
		encoding: "utf8",
		env: {
			PATH: process.env.PATH,
			...env,
		},
	});
	assert.equal(result.status, 0, `session-context-stats failed (exit ${result.status}): ${result.stderr}`);
	return JSON.parse(result.stdout);
}

test("loads built-in model contextWindow values without user models.json overrides (S09R0-5)", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-ctx-builtin-"));
	try {
		const fakeHome = join(dir, "home");
		const sessionsDir = join(dir, "sessions");
		const workDir = join(dir, "work");
		mkdirSync(fakeHome, { recursive: true });
		mkdirSync(sessionsDir, { recursive: true });
		mkdirSync(workDir, { recursive: true });

		const entries = [
			{ type: "session", id: "s1", timestamp: "2026-11-26T10:00:00.000Z", cwd: workDir },
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-11-26T10:00:01.000Z",
				message: { role: "user", content: [{ type: "text", text: "hi" }] },
			},
			{
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-11-26T10:01:00.000Z",
				message: {
					role: "assistant",
					provider: "anthropic",
					model: "claude-haiku-4-5",
					content: [{ type: "text", text: "ok" }],
					usage: { totalTokens: 170_000 },
				},
			},
		];
		writeFileSync(
			join(sessionsDir, "2026-11-26T10-00-00-000Z_s1.jsonl"),
			`${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
			"utf8",
		);

		// Run from temp dir (outside repo root) with empty HOME (no ~/.nycode/agent/models.json).
		const summary = runStats(["--sessions-dir", sessionsDir, "--all-cwds", "--json"], { HOME: fakeHome }, dir);

		assert.equal(summary.totals.sessions, 1);
		assert.equal(summary.totals.contextKnownSessions, 1);
		assert.deepEqual(summary.totals.contextWindows, [200_000]);
		assert.equal(summary.totals.avgMaxPromptTokens, 170_000);
		assert.equal(summary.totals.avgMaxContextUsagePercent, 85);
		assert.equal(summary.totals.medianMaxContextUsagePercent, 85);
		assert.equal(summary.totals.over80, 1);
		assert.equal(summary.totals.over90, 0);

		const haiku = summary.byModel.find((group) => group.key === "anthropic/claude-haiku-4-5");
		assert.ok(haiku, "expected anthropic/claude-haiku-4-5 in byModel");
		assert.deepEqual(haiku.contextWindows, [200_000]);
		assert.equal(haiku.avgMaxContextUsagePercent, 85);
		assert.equal(haiku.over80, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("computes per-message context usage and preserves peak model across mid-session model switches (S09R0-6)", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-ctx-switch-"));
	try {
		const fakeHome = join(dir, "home");
		const sessionsDir = join(dir, "sessions");
		const workDir = join(dir, "work");
		mkdirSync(join(fakeHome, ".nycode", "agent"), { recursive: true });
		mkdirSync(sessionsDir, { recursive: true });
		mkdirSync(workDir, { recursive: true });

		writeFileSync(
			join(fakeHome, ".nycode", "agent", "models.json"),
			JSON.stringify({
				providers: {
					"test-provider": {
						models: [
							{ id: "small-window", contextWindow: 200_000 },
							{ id: "large-window", contextWindow: 1_000_000 },
						],
					},
				},
			}),
			"utf8",
		);

		// Session 1: hits 85% (170k/200k) on small-window, then switches to large-window (30k/1M = 3%).
		const session1 = [
			{ type: "session", id: "s1", timestamp: "2026-11-26T10:00:00.000Z", cwd: workDir },
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-11-26T10:00:01.000Z",
				message: { role: "user", content: [{ type: "text", text: "first" }] },
			},
			{
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-11-26T10:01:00.000Z",
				message: {
					role: "assistant",
					provider: "test-provider",
					model: "small-window",
					content: [{ type: "text", text: "heavy" }],
					usage: { totalTokens: 170_000 },
				},
			},
			{
				type: "model_change",
				id: "mc1",
				parentId: "a1",
				timestamp: "2026-11-26T10:02:00.000Z",
				provider: "test-provider",
				modelId: "large-window",
			},
			{
				type: "message",
				id: "a2",
				parentId: "mc1",
				timestamp: "2026-11-26T10:03:00.000Z",
				message: {
					role: "assistant",
					provider: "test-provider",
					model: "large-window",
					content: [{ type: "text", text: "light" }],
					usage: { totalTokens: 30_000 },
				},
			},
		];
		writeFileSync(
			join(sessionsDir, "2026-11-26T10-00-00-000Z_s1.jsonl"),
			`${session1.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
			"utf8",
		);

		const summary = runStats(["--sessions-dir", sessionsDir, "--all-cwds", "--json"], { HOME: fakeHome }, dir);

		assert.equal(summary.totals.sessions, 1);
		assert.equal(summary.totals.avgMaxPromptTokens, 170_000);
		assert.equal(summary.totals.avgMaxContextUsagePercent, 85);
		assert.equal(summary.totals.over80, 1);
		assert.equal(summary.totals.over90, 0);

		const small = summary.byModel.find((group) => group.key === "test-provider/small-window");
		const large = summary.byModel.find((group) => group.key === "test-provider/large-window");
		assert.ok(small, "expected test-provider/small-window in byModel");
		assert.ok(large, "expected test-provider/large-window in byModel");
		assert.equal(small.avgMaxPromptTokens, 170_000);
		assert.equal(small.avgMaxContextUsagePercent, 85);
		assert.equal(small.over80, 1);
		assert.deepEqual(small.contextWindows, [200_000]);

		// large-window must NOT inherit small-window's 170k peak tokens.
		assert.equal(large.avgMaxPromptTokens, 30_000);
		assert.equal(large.avgMaxContextUsagePercent, 3);
		assert.equal(large.over80, 0);
		assert.deepEqual(large.contextWindows, [1_000_000]);

		// Filtering to large-window must reflect only large-window usage, not small-window's peak.
		const largeOnly = runStats(
			["--sessions-dir", sessionsDir, "--all-cwds", "--model", "large-window", "--json"],
			{ HOME: fakeHome },
			dir,
		);
		assert.equal(largeOnly.totals.sessions, 1);
		assert.equal(largeOnly.totals.avgMaxPromptTokens, 30_000);
		assert.equal(largeOnly.totals.avgMaxContextUsagePercent, 3);
		assert.equal(largeOnly.totals.over80, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("uses active model contextWindow for compaction tokensBefore before switching models (S09R0-6)", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-ctx-compact-"));
	try {
		const fakeHome = join(dir, "home");
		const sessionsDir = join(dir, "sessions");
		const workDir = join(dir, "work");
		mkdirSync(join(fakeHome, ".nycode", "agent"), { recursive: true });
		mkdirSync(sessionsDir, { recursive: true });
		mkdirSync(workDir, { recursive: true });

		writeFileSync(
			join(fakeHome, ".nycode", "agent", "models.json"),
			JSON.stringify({
				providers: {
					"test-provider": {
						models: [
							{ id: "small-window", contextWindow: 200_000 },
							{ id: "large-window", contextWindow: 1_000_000 },
						],
					},
				},
			}),
			"utf8",
		);

		const entries = [
			{ type: "session", id: "s1", timestamp: "2026-11-26T10:00:00.000Z", cwd: workDir },
			{
				type: "message",
				id: "a1",
				parentId: null,
				timestamp: "2026-11-26T10:01:00.000Z",
				message: {
					role: "assistant",
					provider: "test-provider",
					model: "small-window",
					content: [{ type: "text", text: "before compact" }],
					usage: { totalTokens: 160_000 },
				},
			},
			{
				type: "compaction",
				id: "c1",
				parentId: "a1",
				timestamp: "2026-11-26T10:02:00.000Z",
				summary: "compacted",
				firstKeptEntryId: "a1",
				tokensBefore: 184_000,
			},
			{
				type: "model_change",
				id: "mc1",
				parentId: "c1",
				timestamp: "2026-11-26T10:03:00.000Z",
				provider: "test-provider",
				modelId: "large-window",
			},
			{
				type: "message",
				id: "a2",
				parentId: "mc1",
				timestamp: "2026-11-26T10:04:00.000Z",
				message: {
					role: "assistant",
					provider: "test-provider",
					model: "large-window",
					content: [{ type: "text", text: "after switch" }],
					usage: { totalTokens: 50_000 },
				},
			},
		];
		writeFileSync(
			join(sessionsDir, "2026-11-26T10-00-00-000Z_s1.jsonl"),
			`${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
			"utf8",
		);

		const summary = runStats(["--sessions-dir", sessionsDir, "--all-cwds", "--json"], { HOME: fakeHome }, dir);

		// 184k / 200k = 92% under small-window (not 184k / 1M = 18.4% under large-window).
		assert.equal(summary.totals.avgMaxContextUsagePercent, 92);
		assert.equal(summary.totals.medianPreFirstCompactionUsagePercent, 92);
		assert.equal(summary.totals.over80, 1);
		assert.equal(summary.totals.over90, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
