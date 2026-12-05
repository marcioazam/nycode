import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = resolve(fileURLToPath(new URL("./stats.ts", import.meta.url)));

// Context-economy audit A2: compaction summaries and usage entries (cache warming, subagents) are paid calls too,
// and were left out of the totals.
test("counts the usage of compaction and usage entries next to assistant messages", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-stats-"));
	try {
		const sessionDir = join(dir, "--proj-demo--");
		mkdirSync(sessionDir, { recursive: true });
		const now = new Date().toISOString();
		const usage = (cost: number) => ({ input: 10, output: 1, totalTokens: 11, cost: { total: cost } });
		const entries = [
			{ type: "message", message: { role: "assistant", provider: "anthropic", timestamp: Date.now(), usage: usage(1) } },
			{ type: "compaction", timestamp: now, summary: "s", usage: usage(0.5) },
			{ type: "usage", timestamp: now, kind: "cache_warm", provider: "anthropic", usage: usage(0.25) },
			{ type: "usage", timestamp: "2020-01-01T00:00:00.000Z", kind: "cache_warm", provider: "anthropic", usage: usage(8) },
			{ type: "compaction", timestamp: now, summary: "from an extension, no usage" },
		];
		writeFileSync(join(sessionDir, "s.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--cwd", "/proj/demo", "--sessions-base", dir], {
			encoding: "utf8",
		});
		assert.equal(run.status, 0, run.stderr);
		const line = (label: string) => run.stdout.split("\n").find((text) => text.trimStart().startsWith(label)) ?? "";
		assert.match(line("TOTAL"), /messages: +1 .*cost: +\$1\.7500/);
		assert.match(line("anthropic"), /cost: +\$1\.2500/);
		assert.match(line("(compaction)"), /messages: +0 .*cost: +\$0\.5000/);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

// Scripts audit 2026-12-02 (D10): stats.ts looked only in the legacy `--slug--` dir and missed the hashed
// `--slug-<hash>--` dirs current sessions are written to.
test("finds sessions in the hashed session dir by the cwd in their header", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-stats-"));
	try {
		const sessionDir = join(dir, "--proj-demo-0123456789ab--");
		mkdirSync(sessionDir, { recursive: true });
		const entries = [
			{ type: "session", version: 3, id: "s1", timestamp: new Date().toISOString(), cwd: "/proj/demo" },
			{
				type: "message",
				message: {
					role: "assistant",
					provider: "anthropic",
					timestamp: Date.now(),
					usage: { input: 10, output: 1, totalTokens: 11, cost: { total: 2 } },
				},
			},
		];
		writeFileSync(join(sessionDir, "s.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--cwd", "/proj/demo", "--sessions-base", dir], {
			encoding: "utf8",
		});
		assert.equal(run.status, 0, run.stderr);
		const total = run.stdout.split("\n").find((text) => text.trimStart().startsWith("TOTAL")) ?? "";
		assert.match(total, /messages: +1 .*cost: +\$2\.0000/);
	} finally {
		rmSync(dir, { recursive: true });
	}
});
