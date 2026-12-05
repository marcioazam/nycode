import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { encodeSessionDir } from "./cost.ts";

const SCRIPT_PATH = resolve(fileURLToPath(new URL("./session-transcripts.ts", import.meta.url)));

function cwdToSessionDir(cwd: string): string {
	const normalized = resolve(cwd).replace(/\//g, "-");
	return `--${normalized.slice(1)}--`;
}

test("finds sessions in the hashed session directory", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-transcripts-hashed-"));
	try {
		const fakeHome = join(dir, "home");
		const workDir = join(dir, "work");
		const outputDir = join(dir, "out");
		mkdirSync(workDir, { recursive: true });
		const sessionDir = join(fakeHome, ".nycode", "agent", "sessions", encodeSessionDir(resolve(workDir)));
		mkdirSync(sessionDir, { recursive: true });
		const entries = [
			{ type: "session", id: "s", timestamp: "2026-12-02T00:00:00.000Z", cwd: workDir },
			{
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: "2026-12-02T00:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "hashed dir prompt" }] },
			},
		];
		writeFileSync(join(sessionDir, "s1.jsonl"), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");
		// A newer session of the same cwd in a dir that sorts first by path (a moved project, found by its header).
		const movedDir = join(fakeHome, ".nycode", "agent", "sessions", "--aaa-moved--");
		mkdirSync(movedDir, { recursive: true });
		const newer = [entries[0], { ...entries[1], message: { role: "user", content: [{ type: "text", text: "newer prompt" }] } }];
		writeFileSync(join(movedDir, "s2.jsonl"), `${newer.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");

		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--output", outputDir, workDir], {
			encoding: "utf8",
			env: { PATH: dirname(process.execPath), HOME: fakeHome, TMPDIR: dir, NO_COLOR: "1" },
		});

		assert.equal(run.status, 0, `session-transcripts failed: ${run.stderr}`);
		assert.match(run.stdout, /Found 2 session files/);
		const transcript = readFileSync(join(outputDir, "session-transcripts-000.txt"), "utf8");
		// Sessions stay in file-name (timestamp) order across dirs.
		assert.ok(transcript.indexOf("hashed dir prompt") >= 0);
		assert.ok(transcript.indexOf("hashed dir prompt") < transcript.indexOf("newer prompt"), transcript);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// Match any C0 control char (except \n and \t), DEL, or C1 control char.
const FORBIDDEN_MULTILINE_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

test("sanitizes subagent text deltas, tool names/paths, and stderr before printing to terminal", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-transcripts-"));
	try {
		const fakeHome = join(dir, "home");
		const workDir = join(dir, "work");
		const outputDir = join(dir, "out");
		const binDir = join(dir, "bin");
		mkdirSync(workDir, { recursive: true });
		mkdirSync(binDir, { recursive: true });

		const sessionDir = join(fakeHome, ".nycode", "agent", "sessions", cwdToSessionDir(workDir));
		mkdirSync(sessionDir, { recursive: true });
		const sessionEntry = JSON.stringify({
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: "2026-11-26T00:00:00.000Z",
			message: { role: "user", content: [{ type: "text", text: "analyze this" }] },
		});
		writeFileSync(join(sessionDir, "s1.jsonl"), `${sessionEntry}\n`, "utf8");

		// Fake Nycode subagent emitting malicious ANSI/OSC/C1/control sequences in text, tool args, and stderr.
		const fakeNycodePath = join(binDir, "nycode");
		const fakeNycodeScript = [
			`#!${process.execPath}`,
			"const events = [",
			'  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hello \\u001b[2J\\u001b[H\\u001b]52;c;ZGF0YQ==\\u0007\\u009b31mworld\\u0007" } },',
			'  { type: "tool_execution_start", toolName: "read", args: { path: "/tmp/bad\\u001b]0;title\\u0007\\u001b[31m.txt", offset: 1, limit: 10 } },',
			'  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "tail\\u001b_APC\\u001b\\\\ok\\u007f" } },',
			'  { type: "turn_end" },',
			"];",
			'for (const ev of events) process.stdout.write(JSON.stringify(ev) + "\\n");',
			'process.stderr.write("err1 \\u001b[2J\\u001b]52;c;abc\\u0007\\u0007\\r\\n\\terr2 \\u009b2K\\rspoof\\n");',
			"process.exit(0);",
		].join("\n");
		writeFileSync(fakeNycodePath, `${fakeNycodeScript}\n`, "utf8");
		chmodSync(fakeNycodePath, 0o755);

		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--analyze", "--output", outputDir, workDir], {
			encoding: "utf8",
			env: {
				PATH: `${binDir}:${dirname(process.execPath)}`,
				HOME: fakeHome,
				TMPDIR: dir,
				NO_COLOR: "1",
				FORCE_COLOR: "0",
			},
		});

		assert.equal(run.status, 0, `session-transcripts failed: ${run.stderr}`);

		// Verify visible text survived while terminal escape sequences and control bytes were stripped.
		assert.equal(
			FORBIDDEN_MULTILINE_CONTROLS.test(run.stdout),
			false,
			`stdout leaked control chars: ${JSON.stringify(run.stdout)}`,
		);
		assert.equal(
			FORBIDDEN_MULTILINE_CONTROLS.test(run.stderr),
			false,
			`stderr leaked control chars: ${JSON.stringify(run.stderr)}`,
		);

		assert.equal(run.stdout.includes("hello world"), true, `expected sanitized text delta in stdout: ${run.stdout}`);
		assert.equal(run.stdout.includes("ZGF0YQ=="), false, "OSC 52 payload must be stripped from stdout");
		assert.equal(run.stdout.includes("title"), false, "OSC 0 title payload must be stripped from tool path");
		assert.equal(
			run.stdout.includes("[read] /tmp/bad.txt offset=1 limit=10"),
			true,
			`expected sanitized read path: ${run.stdout}`,
		);
		assert.equal(run.stdout.includes("tailok"), true, `expected APC-stripped tail text: ${run.stdout}`);

		assert.equal(run.stderr.includes("err1 "), true, `expected sanitized stderr line 1: ${run.stderr}`);
		assert.equal(
			run.stderr.includes("\n\terr2 spoof\n"),
			true,
			`expected preserved newline/tab and stripped CR/CSI in stderr: ${JSON.stringify(run.stderr)}`,
		);
		assert.equal(run.stderr.includes("abc"), false, "OSC 52 payload must be stripped from stderr");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reports missing summary and skips aggregation when outputDir only has stale summaries", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-transcripts-stale-"));
	try {
		const fakeHome = join(dir, "home");
		const workDir = join(dir, "work");
		const outputDir = join(dir, "out");
		const binDir = join(dir, "bin");
		const callLog = join(dir, "calls.log");
		mkdirSync(workDir, { recursive: true });
		mkdirSync(outputDir, { recursive: true });
		mkdirSync(binDir, { recursive: true });

		// Pre-populate stale summaries from an earlier run.
		writeFileSync(join(outputDir, "session-transcripts-000.summary.txt"), "OLD SUMMARY 0", "utf8");
		writeFileSync(join(outputDir, "session-transcripts-001.summary.txt"), "OLD SUMMARY 1", "utf8");
		writeFileSync(join(outputDir, "FINAL-SUMMARY.txt"), "OLD FINAL", "utf8");

		const sessionDir = join(fakeHome, ".nycode", "agent", "sessions", cwdToSessionDir(workDir));
		mkdirSync(sessionDir, { recursive: true });
		const sessionEntry = JSON.stringify({
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: "2026-11-26T00:00:00.000Z",
			message: { role: "user", content: [{ type: "text", text: "fresh transcript content" }] },
		});
		writeFileSync(join(sessionDir, "s1.jsonl"), `${sessionEntry}\n`, "utf8");

		// Fake Nycode subagent exits 0 without writing any summary file.
		const fakeNycodePath = join(binDir, "nycode");
		const fakeNycodeScript = [
			`#!${process.execPath}`,
			'const fs = require("node:fs");',
			`fs.appendFileSync(${JSON.stringify(callLog)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
			"process.exit(0);",
		].join("\n");
		writeFileSync(fakeNycodePath, `${fakeNycodeScript}\n`, "utf8");
		chmodSync(fakeNycodePath, 0o755);

		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--analyze", "--output", outputDir, workDir], {
			encoding: "utf8",
			env: {
				PATH: `${binDir}:${dirname(process.execPath)}`,
				HOME: fakeHome,
				TMPDIR: dir,
				NO_COLOR: "1",
				FORCE_COLOR: "0",
			},
		});

		assert.equal(run.status, 0, `session-transcripts failed: ${run.stderr}`);
		assert.equal(
			run.stderr.includes("Agent finished but did not write session-transcripts-000.summary.txt"),
			true,
			`expected missing summary warning in stderr: ${run.stderr}`,
		);
		assert.equal(
			run.stdout.includes("-> session-transcripts-000.summary.txt"),
			false,
			`stale summary must not be accepted as newly written: ${run.stdout}`,
		);
		assert.equal(
			run.stdout.includes("Created 0 summary files"),
			true,
			`expected 0 summary files created: ${run.stdout}`,
		);
		assert.equal(
			run.stdout.includes("No summary files created. Nothing to aggregate."),
			true,
			`expected aggregation to be skipped: ${run.stdout}`,
		);
		const calls = readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean);
		assert.equal(calls.length, 1, `expected only 1 subagent call (no aggregation), got ${calls.length}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("aggregates only summaries produced by current run and detects missing FINAL-SUMMARY", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-session-transcripts-agg-"));
	try {
		const fakeHome = join(dir, "home");
		const workDir = join(dir, "work");
		const outputDir = join(dir, "out");
		const binDir = join(dir, "bin");
		const promptsLog = join(dir, "prompts.json");
		mkdirSync(workDir, { recursive: true });
		mkdirSync(outputDir, { recursive: true });
		mkdirSync(binDir, { recursive: true });

		// Pre-populate stale extra summary from a larger earlier run and a stale FINAL-SUMMARY.
		writeFileSync(join(outputDir, "session-transcripts-001.summary.txt"), "STALE CHUNK 1", "utf8");
		writeFileSync(join(outputDir, "unrelated.summary.txt"), "UNRELATED FILE", "utf8");
		writeFileSync(join(outputDir, "FINAL-SUMMARY.txt"), "STALE FINAL", "utf8");

		const sessionDir = join(fakeHome, ".nycode", "agent", "sessions", cwdToSessionDir(workDir));
		mkdirSync(sessionDir, { recursive: true });
		const sessionEntry = JSON.stringify({
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: "2026-11-26T00:00:00.000Z",
			message: { role: "user", content: [{ type: "text", text: "fresh transcript content" }] },
		});
		writeFileSync(join(sessionDir, "s1.jsonl"), `${sessionEntry}\n`, "utf8");

		// Fake nycode: writes chunk 0 summary on first call, records prompt on aggregation call without writing FINAL-SUMMARY.
		const fakeNycodePath = join(binDir, "nycode");
		const summary0Path = join(outputDir, "session-transcripts-000.summary.txt");
		const fakeNycodeScript = [
			`#!${process.execPath}`,
			'const fs = require("node:fs");',
			`const logPath = ${JSON.stringify(promptsLog)};`,
			'const prompts = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, "utf8")) : [];',
			'const pIdx = process.argv.indexOf("-p");',
			'const prompt = pIdx !== -1 ? process.argv[pIdx + 1] : "";',
			"prompts.push(prompt);",
			"fs.writeFileSync(logPath, JSON.stringify(prompts, null, 2));",
			"if (prompts.length === 1) {",
			`  fs.writeFileSync(${JSON.stringify(summary0Path)}, "FRESH SUMMARY 0", "utf8");`,
			"}",
			"process.exit(0);",
		].join("\n");
		writeFileSync(fakeNycodePath, `${fakeNycodeScript}\n`, "utf8");
		chmodSync(fakeNycodePath, 0o755);

		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--analyze", "--output", outputDir, workDir], {
			encoding: "utf8",
			env: {
				PATH: `${binDir}:${dirname(process.execPath)}`,
				HOME: fakeHome,
				TMPDIR: dir,
				NO_COLOR: "1",
				FORCE_COLOR: "0",
			},
		});

		assert.equal(run.status, 0, `session-transcripts failed: ${run.stderr}`);
		assert.equal(
			run.stdout.includes("Created 1 summary files"),
			true,
			`expected exactly 1 summary file: ${run.stdout}`,
		);
		const prompts = JSON.parse(readFileSync(promptsLog, "utf8")) as string[];
		assert.equal(prompts.length, 2, "expected 1 analysis call + 1 aggregation call");
		const aggregationPrompt = prompts[1];
		assert.equal(
			aggregationPrompt.includes("session-transcripts-000.summary.txt"),
			true,
			`aggregation prompt must include current summary: ${aggregationPrompt}`,
		);
		assert.equal(
			aggregationPrompt.includes("session-transcripts-001.summary.txt"),
			false,
			`aggregation prompt must not include stale summary: ${aggregationPrompt}`,
		);
		assert.equal(
			aggregationPrompt.includes("unrelated.summary.txt"),
			false,
			`aggregation prompt must not include unrelated summary: ${aggregationPrompt}`,
		);
		assert.equal(
			run.stderr.includes("Agent finished but did not write final summary"),
			true,
			`expected missing FINAL-SUMMARY warning when aggregator did not write it: ${run.stderr}`,
		);
		assert.equal(
			run.stdout.includes("Final Summary Created"),
			false,
			`stale FINAL-SUMMARY must not be reported as created: ${run.stdout}`,
		);
		assert.equal(existsSync(join(outputDir, "unrelated.summary.txt")), true, "unrelated user files must be preserved");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
