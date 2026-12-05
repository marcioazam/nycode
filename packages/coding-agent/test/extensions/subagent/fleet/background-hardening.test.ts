import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import { setSubagentStartHookRunner } from "../../../../src/extensions/_shared/events/subagent-hooks.ts";
import { runBackgroundMode } from "../../../../src/extensions/subagent/core/modes/background.ts";
import type { SubagentDetails } from "../../../../src/extensions/subagent/core/types.ts";
import {
	activeBackgroundRuns,
	type BackgroundRun,
	backgroundRun,
	createJsonlOutputParser,
	MAX_BACKGROUND_RUNS,
	resetBackgroundRuns,
	resumeBackgroundRun,
	startBackgroundRun,
} from "../../../../src/extensions/subagent/fleet/background.ts";
import { activeAutoBatchSlots, reserveAutoBatchSlot } from "../../../../src/extensions/subagent/fleet/detach.ts";
import { createFleetSource } from "../../../../src/extensions/subagent/fleet/source.ts";
import {
	appendTranscript,
	ensureFleetDir,
	readRecord,
	readTranscript,
	removeFleetDir,
} from "../../../../src/extensions/subagent/fleet/store.ts";
import { configuredRuntime, startTracking } from "../../../../src/extensions/subagent/fleet/tracker.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";
import { backgroundCompletionText } from "../../../../src/extensions/subagent/registry/registry-text.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

const { tmp } = fleetTestEnv("bg-hardening-");

async function waitFor<T>(label: string, probe: () => T | undefined | false, timeoutMs = 5000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = probe();
		if (value) return value;
		if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

describe("fleet/background hardening (S02G3R3-002, S02G3R3-001, S02G3R3-003, S02G2R1-S1-F)", () => {
	const releases: Array<() => void> = [];
	const savedTmpDir = process.env.TMPDIR;

	afterEach(() => {
		process.env.TMPDIR = savedTmpDir;
		setSubagentStartHookRunner(undefined);
		for (const release of releases.splice(0)) release();
		resetBackgroundRuns();
		removeFleetDir();
		delete process.env.NYCODE_SUBAGENT_DEPTH;
		delete process.env.NYCODE_SUBAGENT;
	});

	// S02G3R3-002: a child killed by an external signal (SIGKILL / OOM) produces code=null on close.
	// It must NOT collapse to exitCode 0 and mark the persistent fleet record as "done".
	it("records an externally SIGKILLed background child as failed with non-zero exitCode in registry and fleet record (S02G3R3-002)", async () => {
		const fleetDir = ensureFleetDir();
		expect(fleetDir).toBeTruthy();

		let resolveDone!: (run: BackgroundRun) => void;
		const finished = new Promise<BackgroundRun>((resolve) => {
			resolveDone = resolve;
		});

		const id = startBackgroundRun(
			"worker",
			"long task",
			{
				command: process.execPath,
				args: ["-e", "setTimeout(() => {}, 30000)"],
				cwd: tmp,
			},
			(run) => resolveDone(run),
		);
		expect(id).toBeTruthy();

		const pid = await waitFor("child pid in fleet record", () => readRecord(fleetDir!, id!)?.pid);
		process.kill(pid, "SIGKILL");

		const run = await finished;
		expect(run.state).toBe("failed");
		expect(run.exitCode).not.toBe(0);
		expect(run.exitCode).toBe(1);

		const record = readRecord(fleetDir!, id!);
		expect(record).toBeDefined();
		expect(record!.state).toBe("failed");
		expect(record!.exitCode).not.toBe(0);
	});

	// S02G3R3-001: on async spawn failure (ENOENT), Node emits 'error' then 'close' with code -2.
	// The trailing 'close' handler must not overwrite exitCode to -2 or wipe run.stderr.
	it("preserves exitCode 1 and ENOENT stderr after the trailing close event fires (S02G3R3-001)", async () => {
		const fleetDir = ensureFleetDir();
		expect(fleetDir).toBeTruthy();

		let resolveDone!: (run: BackgroundRun) => void;
		const finished = new Promise<BackgroundRun>((resolve) => {
			resolveDone = resolve;
		});

		const id = startBackgroundRun(
			"worker",
			"missing binary",
			{
				command: join(tmp, "definitely-missing-binary"),
				args: [],
				cwd: tmp,
			},
			(run) => resolveDone(run),
		);
		expect(id).toBeTruthy();

		const run = await finished;
		// Allow the trailing 'close' event (code -2 on Node 24) to fire and settle.
		await new Promise((resolve) => setTimeout(resolve, 100));

		const stored = backgroundRun(id!);
		expect(stored).toBeDefined();
		expect(stored!.state).toBe("failed");
		expect(stored!.exitCode).toBe(1);
		expect(stored!.stderr).toMatch(/ENOENT/);
		expect(backgroundCompletionText(run)).toMatch(/ENOENT/);

		const record = readRecord(fleetDir!, id!);
		expect(record).toBeDefined();
		expect(record!.state).toBe("failed");
		expect(record!.exitCode).toBe(1);
		expect(record!.error).toMatch(/ENOENT/);
	});

	// S02G3R3-003: resumeBackgroundRun and startBackgroundRun must count activeAutoBatchSlots()
	// toward the shared MAX_BACKGROUND_RUNS concurrency cap.
	it("enforces shared auto-batch slots cap in resumeBackgroundRun and startBackgroundRun (S02G3R3-003)", async () => {
		let resolveFirst!: (run: BackgroundRun) => void;
		const firstDone = new Promise<BackgroundRun>((resolve) => {
			resolveFirst = resolve;
		});

		const id = startBackgroundRun(
			"worker",
			"initial task",
			{
				command: process.execPath,
				args: ["-e", "process.exit(0)", "initial task"],
				cwd: tmp,
			},
			(run) => resolveFirst(run),
		);
		expect(id).toBeTruthy();
		await firstDone;
		expect(activeBackgroundRuns()).toBe(0);

		for (let i = 0; i < MAX_BACKGROUND_RUNS; i++) {
			const release = reserveAutoBatchSlot(0);
			expect(release).toBeTypeOf("function");
			releases.push(release!);
		}
		expect(activeAutoBatchSlots()).toBe(MAX_BACKGROUND_RUNS);

		expect(resumeBackgroundRun(id!, "follow-up task", () => {})).toBe("at-capacity");
		expect(
			startBackgroundRun(
				"worker",
				"extra",
				{ command: process.execPath, args: ["-e", "process.exit(0)"], cwd: tmp },
				() => {},
			),
		).toBeNull();
	});

	// S02G2R1-S1-F: when mkdtempSync for nycode-bg-session- throws, startBackgroundRun must not throw
	// synchronously before registration and leak the prompt temp dir and git worktree/branch.
	it("cleans up prompt temp dir and git worktree when session temp-dir creation fails (S02G2R1-S1-F)", async () => {
		const repoDir = fs.mkdtempSync(join(tmp, "repo-"));
		execFileSync("git", ["init", "-q"], { cwd: repoDir });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
		execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
		fs.writeFileSync(join(repoDir, "README.md"), "hello\n");
		execFileSync("git", ["add", "README.md"], { cwd: repoDir });
		execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });

		const osTmpDir = process.env.TMPDIR!;
		const promptDirsBefore = new Set(fs.readdirSync(osTmpDir).filter((n) => n.startsWith("nycode-subagent-")));

		// After prompt temp file and git worktree are created, point TMPDIR to a missing directory
		// so fs.mkdtempSync(path.join(os.tmpdir(), "nycode-bg-session-")) throws synchronously.
		setSubagentStartHookRunner(async () => {
			process.env.TMPDIR = join(tmp, "missing-bg-session-tmp");
			return [];
		});

		const deliveredMessages: string[] = [];
		const fakeNycode = {
			events: {
				emit: () => {},
			},
			sendMessage: (msg: { content: string }) => {
				deliveredMessages.push(msg.content);
			},
		} as unknown as ExtensionAPI;

		const agent: AgentConfig = {
			name: "wt-worker",
			description: "worktree worker",
			systemPrompt: "You are a worker agent.",
			source: "user",
			filePath: join(tmp, "wt-worker.md"),
			isolation: "worktree",
		};

		const result = await runBackgroundMode(
			{ agent: "wt-worker", task: "do work", background: true },
			{
				agents: [agent],
				defaultCwd: repoDir,
				nycode: fakeNycode,
				deliver: (fn) => fn(fakeNycode, false),
				makeDetails: () => () => ({}) as unknown as SubagentDetails,
				skillRoots: [],
				availableModels: [],
				projectApproved: true,
			},
		);

		expect(result.content.length).toBeGreaterThan(0);

		// Wait for deferred failure completion + async worktree cleanup to settle.
		await waitFor("failure completion notice", () => deliveredMessages.length > 0);

		expect(deliveredMessages[0]).toMatch(/ENOENT/);
		expect(activeBackgroundRuns()).toBe(0);

		// Prompt temp directory must have been removed.
		const promptDirsAfter = fs.readdirSync(osTmpDir).filter((n) => n.startsWith("nycode-subagent-"));
		expect(promptDirsAfter.filter((d) => !promptDirsBefore.has(d))).toEqual([]);

		// Temporary git worktree and agent/* branch must have been cleaned up.
		const worktreeList = execFileSync("git", ["worktree", "list", "--porcelain"], {
			cwd: repoDir,
			encoding: "utf8",
		});
		const worktreePaths = worktreeList
			.split("\n")
			.filter((line) => line.startsWith("worktree "))
			.map((line) => line.slice("worktree ".length));
		expect(worktreePaths).toHaveLength(1);

		const agentBranches = execFileSync("git", ["branch", "--list", "agent/*"], {
			cwd: repoDir,
			encoding: "utf8",
		}).trim();
		expect(agentBranches).toBe("");
	});

	it("updates --model, clears stale routing env, and records new runtime on direct resumeBackgroundRun (H-044)", async () => {
		const fleetDir = ensureFleetDir();
		if (!fleetDir) throw new Error("expected fleetDir");
		const echoChild = join(tmp, "echo-resume-child.mjs");
		fs.writeFileSync(
			echoChild,
			`const payload = { args: process.argv.slice(2), parentModel: process.env.NYCODE_SUBAGENT_PARENT_MODEL ?? null, keepHook: process.env.KEEP_HOOK ?? null };
process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: JSON.stringify(payload) }], stopReason: "stop" } }) + "\\n");
`,
		);

		let done1: (run: BackgroundRun) => void = () => {};
		const firstPromise = new Promise<BackgroundRun>((resolve) => {
			done1 = resolve;
		});
		const id = startBackgroundRun(
			"worker",
			"first brief",
			{
				command: process.execPath,
				args: [echoChild, "--mode", "json", "-p", "--no-session", "--model", "anthropic3/old:low", "first brief"],
				cwd: tmp,
				env: { NYCODE_SUBAGENT_PARENT_MODEL: "anthropic3/old", KEEP_HOOK: "1" },
			},
			(run) => done1(run),
		);
		if (!id) throw new Error("expected run id");
		const firstRun = await firstPromise;
		expect(firstRun.state).toBe("done");

		let done2: (run: BackgroundRun) => void = () => {};
		const secondPromise = new Promise<BackgroundRun>((resolve) => {
			done2 = resolve;
		});
		const outcome = resumeBackgroundRun(id, "second brief", (run) => done2(run), {
			request: { model: "anthropic/claude-opus-5-5", effort: "high" },
		});
		expect(outcome).toBe("resumed");
		const secondRun = await secondPromise;
		expect(secondRun.state).toBe("done");
		const parsed: {
			args: string[];
			parentModel: string | null;
			keepHook: string | null;
		} = JSON.parse(secondRun.output ?? "{}");
		expect(parsed.args.filter((a) => a === "--model")).toEqual(["--model"]);
		expect(parsed.args[parsed.args.indexOf("--model") + 1]).toBe("anthropic/claude-opus-5-5:high");
		expect(parsed.args.at(-1)).toBe("Task: second brief");
		expect(parsed.parentModel).toBeNull();
		expect(parsed.keepHook).toBe("1");

		const record = readRecord(fleetDir, id);
		expect(record?.model).toBe("anthropic/claude-opus-5-5");
		expect(record?.effort).toBe("high");
	});
});

describe("EXT34 fleet hardening regressions and properties (U02-EXT34-001..006)", () => {
	afterEach(() => {
		resetBackgroundRuns();
		removeFleetDir();
	});

	// U02-EXT34-001: tracker line forwarding must share the 1 MiB stdout cap instead of keeping an unbounded buffer.
	it("drops stdout lines larger than 1 MiB before forwarding to onLine and still parses subsequent lines (U02-EXT34-001)", () => {
		const seen: string[] = [];
		const parser = createJsonlOutputParser(undefined, undefined, (line) => seen.push(line));
		const oversized = `${"x".repeat(1024 * 1024 + 64)}\n`;
		const valid = JSON.stringify({
			type: "message_end",
			message: { role: "assistant", content: [{ type: "text", text: "after-oversized" }] },
		});
		parser.push(oversized.slice(0, 600_000));
		parser.push(oversized.slice(600_000));
		parser.push(`${valid}\n`);
		const out = parser.flush();
		expect(out.text).toBe("after-oversized");
		expect(out.turns).toBe(1);
		expect(seen).toEqual([valid]);
	});

	// U02-EXT34-002: copySessionTranscript must write into a private 0o700 temp dir with COPYFILE_EXCL, never following a predictable symlink in tmpdir.
	it("writes capped background transcripts into a private 0o700 dir with 0o600 mode and ignores planted symlinks (U02-EXT34-002)", async () => {
		const id = "bg-cafe1234";
		const victim = join(tmp, "symlink-victim.txt");
		fs.writeFileSync(victim, "untouched");
		const predictable = join(tmpdir(), `nycode-subagent-capped-${id}.jsonl`);
		fs.rmSync(predictable, { force: true });
		fs.symlinkSync(victim, predictable);

		const childScript = join(tmp, "capped-child.mjs");
		fs.writeFileSync(
			childScript,
			[
				'import { writeFileSync } from "node:fs";',
				'import { join } from "node:path";',
				'const dirIdx = process.argv.indexOf("--session-dir");',
				"const sessionDir = dirIdx >= 0 ? process.argv[dirIdx + 1] : undefined;",
				'if (sessionDir) writeFileSync(join(sessionDir, "session.jsonl"), \'{"type":"session"}\\n\');',
				'process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "turn1" }] } }) + "\\n");',
				"setInterval(() => {}, 1000);",
			].join("\n"),
		);

		let transcriptDir: string | undefined;
		try {
			let done: (run: BackgroundRun) => void = () => {};
			const finished = new Promise<BackgroundRun>((resolve) => {
				done = resolve;
			});
			const started = startBackgroundRun(
				"worker",
				"capped task",
				{ command: process.execPath, args: [childScript, "--no-session"], cwd: tmp, maxTurns: 1 },
				(run) => done(run),
				id,
			);
			expect(started).toBe(id);
			const run = await finished;
			expect(run.partial).toBe(true);
			expect(fs.readFileSync(victim, "utf8")).toBe("untouched");
			const match = /Transcript saved to (.+)$/m.exec(run.partialSummary ?? "");
			expect(match?.[1]).toBeTruthy();
			const dest = match?.[1]?.trim();
			if (!dest) return;
			transcriptDir = dirname(dest);
			expect(dest).not.toBe(predictable);
			expect(fs.statSync(transcriptDir).mode & 0o777).toBe(0o700);
			expect(fs.statSync(dest).mode & 0o777).toBe(0o600);
		} finally {
			fs.rmSync(predictable, { force: true });
			if (transcriptDir) fs.rmSync(transcriptDir, { recursive: true, force: true });
		}
	});

	// U02-EXT34-004: tracker must reject non-finite usage numbers and sanitize toolName before persisting.
	it("guards non-finite cost/tokens and sanitizes toolName in fleet tracker (U02-EXT34-004)", () => {
		const fleetDir = ensureFleetDir();
		expect(fleetDir).toBeTruthy();
		if (!fleetDir) return;
		const id = "bg-11223344";
		const tracker = startTracking({ id, agent: "worker", task: "check", background: true });
		expect(tracker).toBeDefined();
		if (!tracker) return;

		tracker.onLine(
			JSON.stringify({
				type: "message_end",
				message: {
					role: "assistant",
					usage: {
						input: "NaN",
						output: 5,
						cacheRead: -10,
						cacheWrite: null,
						totalTokens: "Infinity",
						cost: { total: "Infinity" },
					},
					content: [{ type: "text", text: "ok" }],
				},
			}),
		);
		tracker.onLine(
			JSON.stringify({
				type: "tool_execution_start",
				toolName: "bash\x1b[31m\x1b]52;c;AA==\x07",
				args: { command: "ls" },
			}),
		);
		tracker.onLine(
			JSON.stringify({
				type: "tool_execution_end",
				toolName: "bash\x1b[2J",
				result: { content: [{ type: "text", text: "done" }] },
				isError: false,
			}),
		);
		tracker.flush(true);

		const rec = readRecord(fleetDir, id);
		expect(rec).toBeDefined();
		expect(Number.isFinite(rec?.cost)).toBe(true);
		expect(rec?.cost).toBe(0);
		expect(rec?.tokens.input).toBe(0);
		expect(rec?.tokens.output).toBe(5);
		expect(rec?.tokens.cacheRead).toBe(0);
		expect(rec?.tokens.context).toBe(0);

		const transcript = readTranscript(fleetDir, id, 0);
		for (const item of transcript.items) {
			if (item.tool !== undefined) {
				expect(item.tool).toBe("bash");
				expect(item.tool.includes("\x1b")).toBe(false);
			}
		}
		tracker.finish({ exitCode: 0, cancelled: false, partial: false });
	});

	// U02-EXT34-005: fs.watch handle in fleet source must be unref()'d so it does not keep the Node event loop alive.
	it("unrefs the fleet directory fs.watch handle on subscribe (U02-EXT34-005)", () => {
		const fleetDir = ensureFleetDir();
		expect(fleetDir).toBeTruthy();
		const isFsWatch = (resource: string) => /fs.*(?:watch|event)/i.test(resource);
		const before = process.getActiveResourcesInfo().filter(isFsWatch).length;
		const source = createFleetSource({ resume: () => false });
		const off = source.onChange(() => {});
		try {
			const after = process.getActiveResourcesInfo().filter(isFsWatch).length;
			expect(after).toBe(before);
		} finally {
			off();
		}
	});

	// U02-EXT34-006: repeated raw resumes must remove the prior rebuiltPromptDir, and removeFleetDir must prune transcriptBytes.
	it("cleans up previous rebuiltPromptDir on repeated raw resumes and resets transcript cap state on removeFleetDir (U02-EXT34-006)", async () => {
		const fleetDir = ensureFleetDir();
		expect(fleetDir).toBeTruthy();
		if (fleetDir) {
			const runId = "bg-aabbccdd";
			appendTranscript(fleetDir, runId, { t: 1, kind: "note", text: "first" });
			removeFleetDir();
			const nextDir = ensureFleetDir();
			expect(nextDir).toBeTruthy();
			if (nextDir) {
				appendTranscript(nextDir, runId, { t: 2, kind: "note", text: "second" });
				expect(readTranscript(nextDir, runId, 0).items.map((i) => i.text)).toEqual(["second"]);
			}
		}

		const exitChild = join(tmp, "noop-child.mjs");
		fs.writeFileSync(
			exitChild,
			'process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }) + "\\n");\n',
		);

		let resolveFirst: (run: BackgroundRun) => void = () => {};
		const firstDone = new Promise<BackgroundRun>((resolve) => {
			resolveFirst = resolve;
		});
		const id = startBackgroundRun(
			"worker",
			"initial",
			{
				command: process.execPath,
				// The prompt file is already gone, so each raw resume rebuilds it into a fresh temp dir.
				args: [exitChild, "--system-prompt", join(tmp, "gone-prompt.md"), "--no-session", "initial"],
				cwd: tmp,
				promptBody: "system instructions",
			},
			(run) => resolveFirst(run),
		);
		if (!id) throw new Error("expected run id");
		await firstDone;

		let resolveSecond: (run: BackgroundRun) => void = () => {};
		const secondDone = new Promise<BackgroundRun>((resolve) => {
			resolveSecond = resolve;
		});
		expect(resumeBackgroundRun(id, "resume-1", (run) => resolveSecond(run))).toBe("resumed");
		const firstPromptDir = backgroundRun(id)?.rebuiltPromptDir;
		expect(firstPromptDir).toBeTruthy();
		await secondDone;
		// Temp cleanup removed the rebuilt file but left its dir: the next resume rebuilds and must drop the old dir.
		if (firstPromptDir) fs.rmSync(join(firstPromptDir, "prompt.md"));

		let resolveThird: (run: BackgroundRun) => void = () => {};
		const thirdDone = new Promise<BackgroundRun>((resolve) => {
			resolveThird = resolve;
		});
		expect(resumeBackgroundRun(id, "resume-2", (run) => resolveThird(run))).toBe("resumed");
		const secondPromptDir = backgroundRun(id)?.rebuiltPromptDir;
		expect(secondPromptDir).toBeTruthy();
		expect(secondPromptDir).not.toBe(firstPromptDir);
		if (firstPromptDir) expect(fs.existsSync(firstPromptDir)).toBe(false);
		await thirdDone;
	});

	it("createJsonlOutputParser is invariant to arbitrary chunk split boundaries", () => {
		const msgArb = fc.record({
			text: fc.string({ maxLength: 30 }),
			cost: fc.double({ min: 0, max: 5, noNaN: true, noDefaultInfinity: true }),
		});
		fc.assert(
			fc.property(
				fc.array(msgArb, { maxLength: 8 }),
				fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 20 }),
				(messages, sizes) => {
					const payload = `${messages
						.map((m) =>
							JSON.stringify({
								type: "message_end",
								message: {
									role: "assistant",
									usage: { cost: { total: m.cost } },
									content: [{ type: "text", text: m.text }],
								},
							}),
						)
						.join("\n")}\n`;

					const wholeLines: string[] = [];
					const whole = createJsonlOutputParser(undefined, undefined, (l) => wholeLines.push(l));
					whole.push(payload);
					const expected = whole.flush();

					const chunkLines: string[] = [];
					const chunked = createJsonlOutputParser(undefined, undefined, (l) => chunkLines.push(l));
					let offset = 0;
					let idx = 0;
					while (offset < payload.length) {
						const step = sizes[idx % sizes.length] ?? 1;
						chunked.push(payload.slice(offset, offset + step));
						offset += step;
						idx++;
					}
					const actual = chunked.flush();
					expect(actual).toEqual(expected);
					expect(chunkLines).toEqual(wholeLines);
				},
			),
			{ numRuns: 60 },
		);
	});

	it("configuredRuntime never throws on arbitrary argv arrays and only emits valid thinking levels", () => {
		const validLevels = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);
		const argArb = fc.oneof(
			fc.constant("--model"),
			fc.constant("--thinking"),
			fc.constant("anthropic/claude:high"),
			fc.constant("model:bogus"),
			fc.constant("medium"),
			fc.string({ maxLength: 20 }),
		);
		fc.assert(
			fc.property(fc.array(argArb, { maxLength: 16 }), (args) => {
				const rt = configuredRuntime(args);
				if (rt.effort !== undefined) expect(validLevels.has(rt.effort)).toBe(true);
				if (rt.model !== undefined) expect(rt.model.length).toBeGreaterThan(0);
			}),
			{ numRuns: 80 },
		);
	});
});
