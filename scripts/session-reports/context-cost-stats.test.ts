import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { encodeSessionDir } from "../session-core/cost.ts";

const SCRIPT_PATH = resolve(fileURLToPath(new URL("./context-cost-stats.ts", import.meta.url)));
const T0 = Date.parse("2026-12-01T10:00:00.000Z");

function assistant(id: string, at: number, usage: Record<string, number>, cost: Record<string, number>, call?: object) {
	return {
		type: "message",
		id,
		message: {
			role: "assistant",
			provider: "anthropic",
			model: "claude-test",
			timestamp: at,
			usage: { input: 0, output: 100, cacheRead: 0, cacheWrite: 0, ...usage, cost: { total: 0, ...cost } },
			content: call ? [{ type: "toolCall", ...call }] : [{ type: "text", text: "done" }],
		},
	};
}
function result(toolCallId: string, toolName: string, chars: number, details?: object) {
	return {
		type: "message",
		message: { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "x".repeat(chars) }], details },
	};
}

// One session: a 10-minute pause that loses the cache, a repeated read, six later tool results, a subagent
// run, a compaction summary and a cache-warming request.
const SESSION = [
	{ type: "session", id: "s1", cwd: "/proj/demo" },
	{ type: "message", message: { role: "user", content: [{ type: "text", text: "hi" }] } },
	assistant("a1", T0, { input: 10, cacheWrite: 30_000 }, { cacheWrite: 0.2, total: 0.21 }, { id: "c1", name: "bash", arguments: { command: "ls" } }),
	result("c1", "bash", 4000),
	assistant("a2", T0 + 60_000, { cacheRead: 30_010, cacheWrite: 1_200 }, { total: 0.02 }, { id: "c2", name: "read", arguments: { path: "/a.ts" } }),
	result("c2", "read", 400),
	assistant("a3", T0 + 120_000, { cacheRead: 31_210, cacheWrite: 200 }, { total: 0.02 }, { id: "c3", name: "read", arguments: { path: "/a.ts" } }),
	result("c3", "read", 400),
	result("c4", "subagent", 40, { results: [{ usage: { input: 100, output: 50, cost: 0.3 } }] }),
	...[5, 6, 7, 8, 9].map((n) => result(`c${n}`, "bash", 40)),
	assistant("a4", T0 + 720_000, { cacheWrite: 31_900 }, { cacheWrite: 0.3, total: 0.31 }),
	{ type: "compaction", summary: "s".repeat(400), usage: { input: 30_000, output: 500, cost: { total: 1.5 } } },
	{ type: "usage", kind: "cache_warm", provider: "anthropic", model: "claude-test", timestamp: "2026-12-01T10:20:00.000Z", usage: { cacheRead: 20_000, cost: { total: 0.2 } } },
];

function run(extraArgs: string[], sessionsBase: string) {
	const proc = spawnSync(process.execPath, [SCRIPT_PATH, "--sessions-base", sessionsBase, ...extraArgs], { encoding: "utf8" });
	assert.equal(proc.status, 0, proc.stderr);
	return proc.stdout;
}

function withSessions(check: (sessionsBase: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "nycode-context-cost-"));
	try {
		const sessionDir = join(dir, "--proj-demo--");
		mkdirSync(sessionDir, { recursive: true });
		writeFileSync(join(sessionDir, "s1.jsonl"), `${SESSION.map((entry) => JSON.stringify(entry)).join("\n")}\nnot json\n`);
		check(dir);
	} finally {
		rmSync(dir, { recursive: true });
	}
}

test("reports usage by source, cache misses by cause, prompt composition and repeated reads", () => {
	withSessions((sessionsBase) => {
		const report = JSON.parse(run(["--all-cwds", "--json"], sessionsBase));

		assert.equal(report.sessions, 1);
		assert.equal(report.turns, 4);
		assert.equal(report.usage["assistant messages"].count, 4);
		assert.equal(report.usage["compaction summaries"].cost, 1.5);
		assert.equal(report.usage["usage entries: cache_warm"].cost, 0.2);
		assert.equal(report.usage["subagent results"].cost, 0.3);
		assert.ok(Math.abs(report.totalCost - (0.21 + 0.02 + 0.02 + 0.31 + 1.5 + 0.2 + 0.3)) < 1e-9);

		// a4 came 10 minutes after a3 and read nothing from the cache.
		assert.deepEqual(Object.keys(report.cacheMisses), ["ttl_expired 5-15min"]);
		assert.equal(report.cacheMisses["ttl_expired 5-15min"].count, 1);
		assert.equal(report.cacheMisses["ttl_expired 5-15min"].missedTokens, 31_410);

		// The 1000-token bash result was carried by a2, a3 and a4; a4 also carried five 10-token results.
		assert.equal(report.composition["tool result: bash"], 3050);
		assert.equal(report.composition["fixed prefix (first request)"], 30_010 * 4);
		// By a4 the first four results had five newer ones after them.
		assert.deepEqual(report.oldToolResults, { bash: 1000, read: 200, subagent: 10 });
		assert.deepEqual(report.toolCallsPerTurn, { "0": 1, "1": 3 });
		assert.deepEqual(report.reads, { reads: 2, repeated: 1, repeatedChars: 400 });
		// Three tool-call turns: every result is inside the protected recent groups, so nothing would be pruned.
		assert.equal(report.pruningReplay.compactions, 1);
		assert.equal(report.pruningReplay.planners.microcompact.total, 0);
	});
});

test("replays the pruning planners over the messages held before a compaction", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-context-cost-"));
	try {
		const sessionDir = join(dir, "--proj-demo--");
		mkdirSync(sessionDir, { recursive: true });
		// One 40000-character read, eight bash turns of 12000 characters each, then a compaction.
		const entries: object[] = [
			assistant("a0", T0, { cacheWrite: 1000 }, {}, { id: "c0", name: "read", arguments: { path: "/big.ts" } }),
			{ ...result("c0", "read", 40_000), id: "r0" },
		];
		for (let i = 1; i <= 8; i++) {
			entries.push(assistant(`a${i}`, T0 + i * 1000, { cacheRead: 1000 }, {}, { id: `c${i}`, name: "bash", arguments: { command: "ls" } }));
			entries.push({ ...result(`c${i}`, "bash", 12_000), id: `r${i}` });
		}
		entries.push({ type: "compaction", summary: "summary" });
		writeFileSync(join(sessionDir, "s3.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const { pruningReplay } = JSON.parse(run(["--all-cwds", "--json"], dir));

		assert.equal(pruningReplay.compactions, 1);
		// The five newest tool-call groups are protected: the read and the three oldest bash results go.
		// Each cleared result keeps a 9-token marker: (10000 - 9) + 3 * (3000 - 9).
		assert.equal(pruningReplay.planners.microcompact.total, 9991 + 3 * 2991);
		// Before the newest 20000 tokens lie the read and the first bash result (13000 tokens). The pruner keeps
		// 5120 characters and a marker line of each; shake keeps a one-line notice of each.
		const inRange = (value: number, low: number, high: number) => assert.ok(value >= low && value <= high, String(value));
		inRange(pruningReplay.planners.pruneToolResults.total, 10_350, 10_440);
		inRange(pruningReplay.planners.shake.total, 12_900, 12_990);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("selects one cwd and prints the text report", () => {
	withSessions((sessionsBase) => {
		const text = run(["--cwd", "/proj/demo"], sessionsBase);
		assert.match(text, /Sessions: 1 {2}model turns: 4/);
		assert.match(text, /ttl_expired 5-15min/);
		assert.match(text, /tool result: bash/);
		assert.match(text, /repeated with no edit between: 1/);

		assert.equal(JSON.parse(run(["--cwd", "/proj/other", "--json"], sessionsBase)).sessions, 0);
	});
});

test("an edit between two reads of a file is not a repeated read, and a session with subagent usage entries counts each run once", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-context-cost-"));
	try {
		const sessionDir = join(dir, "--proj-demo--");
		mkdirSync(sessionDir, { recursive: true });
		const entries = [
			assistant("a1", T0, { cacheWrite: 1000 }, { total: 0.1 }, { id: "c1", name: "read", arguments: { path: "/a.ts" } }),
			result("c1", "read", 400),
			assistant("a2", T0 + 1000, { cacheRead: 1000 }, { total: 0.1 }, { id: "c2", name: "edit", arguments: { path: "/a.ts" } }),
			result("c2", "edit", 40),
			assistant("a3", T0 + 2000, { cacheRead: 1000 }, { total: 0.1 }, { id: "c3", name: "read", arguments: { path: "/a.ts" } }),
			result("c3", "read", 400),
			result("c4", "subagent", 40, { results: [{ usage: { input: 100, cost: { total: 0.3 } } }] }),
			{ type: "usage", kind: "subagent", provider: "anthropic", model: "claude-test", timestamp: "2026-12-01T10:00:03.000Z", usage: { input: 100, cost: { total: 0.3 } } },
		];
		writeFileSync(join(sessionDir, "s2.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const report = JSON.parse(run(["--all-cwds", "--json"], dir));

		assert.deepEqual(report.reads, { reads: 2, repeated: 0, repeatedChars: 0 });
		assert.equal(report.usage["usage entries: subagent"].cost, 0.3);
		assert.equal(report.usage["subagent results"], undefined);
	} finally {
		rmSync(dir, { recursive: true });
	}
});


test("finds sessions of one cwd in the hashed SessionManager directory", () => {
	// Regression test: SessionManager writes sessions under `--<slug>-<sha256_12>--` (cost.ts encodeSessionDir);
	// the single-cwd lookup only read the legacy `--<slug>--` dir and reported zero sessions.
	const dir = mkdtempSync(join(tmpdir(), "nycode-context-cost-"));
	try {
		const sessionDir = join(dir, encodeSessionDir("/proj/demo"));
		mkdirSync(sessionDir, { recursive: true });
		writeFileSync(join(sessionDir, "s1.jsonl"), `${SESSION.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
		const report = JSON.parse(run(["--cwd", "/proj/demo", "--json"], dir));
		assert.equal(report.sessions, 1);
		assert.equal(report.turns, 4);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("rejects an invalid --days and a missing sessions directory", () => {
	const bad = spawnSync(process.execPath, [SCRIPT_PATH, "--days", "0"], { encoding: "utf8" });
	assert.notEqual(bad.status, 0);
	assert.match(bad.stderr, /--days must be a positive integer/);
	const missing = spawnSync(process.execPath, [SCRIPT_PATH, "--sessions-base", "/nonexistent-nycode-sessions"], { encoding: "utf8" });
	assert.notEqual(missing.status, 0);
	assert.match(missing.stderr, /Sessions directory not found/);
});

test("reports what the warmer did before a pause miss, idle continuation and the stepped planner", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-context-cost-"));
	try {
		const sessionDir = join(dir, "--proj-demo--");
		mkdirSync(sessionDir, { recursive: true });
		const entries: object[] = [
			// One 100000-character read, then five small results: only the read is older than the five newest.
			assistant("a0", T0, { cacheWrite: 30_000 }, {}, { id: "c0", name: "read", arguments: { path: "/big.ts" } }),
			{ ...result("c0", "read", 100_000), id: "r0" },
		];
		for (let i = 1; i <= 5; i++) {
			entries.push(assistant(`a${i}`, T0 + i * 1000, { cacheRead: 30_000 }, {}, { id: `c${i}`, name: "bash", arguments: { command: "ls" } }));
			entries.push({ ...result(`c${i}`, "bash", 40), id: `r${i}` });
		}
		entries.push(
			// The turn settles; the warmer refreshes once; the next request comes 10 minutes later and misses.
			assistant("a6", T0 + 60_000, { cacheRead: 30_000 }, {}),
			{ type: "usage", kind: "cache_warm", provider: "anthropic", model: "claude-test", timestamp: "2026-12-01T10:05:30.000Z", usage: { cacheRead: 30_000 } },
			assistant("a7", T0 + 660_000, { cacheWrite: 30_000 }, {}),
			{ type: "compaction", summary: "summary" },
		);
		writeFileSync(join(sessionDir, "s4.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const report = JSON.parse(run(["--all-cwds", "--json"], dir));

		assert.deepEqual(Object.keys(report.pauseMisses), ["5-15min, refreshed, then left to expire"]);
		assert.equal(report.pauseMisses["5-15min, refreshed, then left to expire"].count, 1);
		assert.equal(report.cacheMissesByProvider["anthropic: ttl_expired"].count, 1);
		// a6 was still idle at 4.5 and 9 minutes; the request at 10 minutes is within one lifetime of the second
		// refresh only. a7 is followed by nothing: idle at every slot.
		assert.deepEqual(
			report.idleContinuation.slice(0, 3).map((slot: { stillIdle: number; continuedWithinCacheLifetime: number }) => [
				slot.stillIdle,
				slot.continuedWithinCacheLifetime,
			]),
			[
				[2, 0],
				[2, 1],
				[1, 0],
			],
		);
		assert.equal(report.idleContinuation[1].probability, 0.5);
		// 25000 tokens of read minus the 19-token notice that replaces it.
		assert.equal(report.pruningReplay.planners.stepped.total, 24_981);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("a turn that settled moments ago is not counted as idle in slots that have not passed yet", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-context-cost-"));
	try {
		const sessionDir = join(dir, "--proj-demo--");
		mkdirSync(sessionDir, { recursive: true });
		// Settled 6 minutes ago with nothing after it: nothing is known yet about any slot (4.5 min + 5 min of cache).
		const entries = [assistant("a0", Date.now() - 6 * 60_000, { cacheWrite: 30_000 }, {})];
		writeFileSync(join(sessionDir, "s5.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const report = JSON.parse(run(["--all-cwds", "--json"], dir));
		assert.deepEqual(
			report.idleContinuation.map((slot: { stillIdle: number }) => slot.stillIdle),
			[0, 0, 0, 0, 0, 0],
		);
	} finally {
		rmSync(dir, { recursive: true });
	}
});
