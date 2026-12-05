import { execFileSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	attachBgSession,
	listBgAgents,
	readBgLogs,
	removeBgSession,
	respawnBgSession,
	runBgCliCommand,
	stopBgSession,
} from "../../../src/core/background-sessions/client.ts";
import { BgDaemonServer } from "../../../src/core/background-sessions/daemon.ts";
import {
	acquireSessionLock,
	bgSessionPaths,
	bgSessionsRoot,
	ensurePrivateBgDir,
	findLiveBgSessionForSessionFile,
} from "../../../src/core/background-sessions/store.ts";
import { KEYBINDINGS } from "../../../src/core/keybindings/keybindings.ts";
import { createWorktree } from "../../../src/core/worktree/manager.ts";

let root: string;
let agentDir: string;
let sessionFile: string;
let activeDaemons: BgDaemonServer[] = [];

beforeEach(() => {
	// Keep paths short for Unix domain socket sun_path limit (108 bytes on Linux).
	root = mkdtempSync(join(tmpdir(), "nyc-bg-"));
	agentDir = join(root, "ag");
	mkdirSync(agentDir, { recursive: true });
	sessionFile = join(root, "s1.jsonl");
	writeFileSync(sessionFile, '{"type":"session","id":"sess-1"}\n', "utf8");
	activeDaemons = [];
});

afterEach(async () => {
	for (const d of activeDaemons) {
		await d.stop("test cleanup").catch(() => {});
	}
	activeDaemons = [];
	rmSync(root, { recursive: true, force: true });
});

describe("Finding 32: Background sessions daemon lifecycle & security", () => {
	it("registers configurable app.bg.detach keybinding defaulting to ctrl+]", () => {
		expect(KEYBINDINGS["app.bg.detach"].defaultKeys).toBe("ctrl+]");
	});

	it("rejects pre-planted symlinked bg-sessions directory", () => {
		const target = join(root, "real-target");
		mkdirSync(target, { recursive: true });
		symlinkSync(target, bgSessionsRoot(agentDir));
		expect(() => ensurePrivateBgDir(bgSessionsRoot(agentDir))).toThrow(/symlink/i);
	});

	it("enforces 0o700/0o600 permissions, exclusive attach + multi logs -f, detach, lock redirect, stop, respawn, and rm", async () => {
		const receivedInput: string[] = [];
		const daemon = new BgDaemonServer({
			agentDir,
			id: "bg-demo1",
			name: "demo-agent",
			sessionId: "sess-1",
			sessionFile,
			cwd: root,
			version: "2.0.3",
			onInput: (data) => receivedInput.push(data),
		});
		activeDaemons.push(daemon);
		const meta = await daemon.start();

		// Permissions check (POSIX)
		const paths = bgSessionPaths(agentDir, meta.id);
		if (process.platform !== "win32") {
			expect(lstatSync(paths.dir).mode & 0o777).toBe(0o700);
			expect(lstatSync(paths.socketPath).mode & 0o777).toBe(0o600);
			expect(lstatSync(paths.metaPath).mode & 0o777).toBe(0o600);
			expect(lstatSync(paths.tokenPath).mode & 0o777).toBe(0o600);
		}

		// Session lock prevents duplicate acquisition and enables --session/--resume -> attach redirect
		const dupLock = acquireSessionLock(sessionFile, {
			pid: process.pid,
			bgId: "other",
			socketPath: "/tmp/other.sock",
			sessionFile,
			acquiredAt: Date.now(),
		});
		expect(dupLock.kind).toBe("locked");
		const liveOwner = findLiveBgSessionForSessionFile(agentDir, sessionFile);
		expect(liveOwner?.id).toBe("bg-demo1");

		// agents listing
		const agents = await listBgAgents({ agentDir, filter: "running" });
		expect(agents).toHaveLength(1);
		expect(agents[0]?.id).toBe("bg-demo1");
		expect(agents[0]?.alive).toBe(true);

		// CLI agents --json
		const cliOut: string[] = [];
		expect(await runBgCliCommand("agents", ["--json"], { agentDir, stdout: (s) => cliOut.push(s) })).toBe(0);
		const firstCliOut = cliOut[0];
		expect(firstCliOut).toBeDefined();
		if (firstCliOut !== undefined) {
			expect(JSON.parse(firstCliOut)[0].id).toBe("bg-demo1");
		}

		// Write initial output + attach client 1 + reject concurrent attach client 2 + stream live logs
		daemon.writeOutput("hello world\n");
		const input1 = new PassThrough();
		const output1: string[] = [];
		const attach1 = attachBgSession({
			agentDir,
			target: "demo-agent",
			input: input1,
			output: { write: (chunk) => output1.push(chunk) },
		});

		// Wait until client 1 is attached
		for (let i = 0; i < 40 && !daemon.isAttached(); i++) {
			await new Promise((r) => setTimeout(r, 15));
		}
		expect(daemon.isAttached()).toBe(true);

		// Second attach client must be rejected
		const attach2 = await attachBgSession({ agentDir, target: "bg-demo1" });
		expect(attach2.kind).toBe("rejected");

		// Concurrent logs -f reader receives live output
		const logAbort = new AbortController();
		const logChunks: string[] = [];
		const logsPromise = readBgLogs({
			agentDir,
			target: "bg-demo1",
			follow: true,
			output: (chunk) => logChunks.push(chunk),
			signal: logAbort.signal,
		});
		for (let i = 0; i < 40 && daemon.subscriberCount() < 1; i++) {
			await new Promise((r) => setTimeout(r, 15));
		}
		daemon.writeOutput("second line\n");
		input1.write("user input");
		for (let i = 0; i < 40 && receivedInput.length === 0; i++) {
			await new Promise((r) => setTimeout(r, 15));
		}
		expect(receivedInput).toEqual(["user input"]);

		// Detach client 1 via ctrl+] (\x1d) without stopping daemon
		input1.write("\x1d");
		const res1 = await attach1;
		expect(res1.kind).toBe("detached");
		expect(output1.join("")).toContain("hello world");
		expect(output1.join("")).toContain("second line");

		logAbort.abort();
		await logsPromise;
		expect(logChunks.join("")).toContain("second line");

		// Stop preserves transcript JSONL and releases lock
		const stopped = await stopBgSession({ agentDir, target: "bg-demo1" });
		expect(stopped.ok).toBe(true);
		expect(existsSync(sessionFile)).toBe(true);
		expect(readFileSync(sessionFile, "utf8")).toContain("sess-1");
		expect(findLiveBgSessionForSessionFile(agentDir, sessionFile)).toBeUndefined();

		// Respawn updates version while preserving sessionId & sessionFile
		const respawned = await respawnBgSession({
			agentDir,
			target: "bg-demo1",
			version: "2.1.0",
			spawner: async () => ({ ok: true, pid: 999999, version: "2.1.0" }),
		});
		expect(respawned.ok).toBe(true);
		if (respawned.ok) {
			expect(respawned.respawned[0]?.version).toBe("2.1.0");
			expect(respawned.respawned[0]?.sessionFile).toBe(sessionFile);
		}
	});

	it("rm removes associated git worktree while preserving session transcript JSONL", async () => {
		const repoDir = join(root, "repo");
		mkdirSync(repoDir, { recursive: true });
		const gitEnv = {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.com",
		};
		execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, env: gitEnv });
		writeFileSync(join(repoDir, "a.txt"), "hello\n");
		execFileSync("git", ["add", "."], { cwd: repoDir, env: gitEnv });
		execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, env: gitEnv });

		const created = await createWorktree({ repoCwd: repoDir, name: "bg-wt" });
		expect(created.kind).toBe("created");
		if (created.kind !== "created") return;

		const daemon = new BgDaemonServer({
			agentDir,
			id: "bg-wt1",
			sessionId: "sess-wt",
			sessionFile,
			cwd: created.worktree.dir,
			version: "2.0.3",
			worktree: {
				dir: created.worktree.dir,
				branch: created.worktree.branch,
				repoRoot: created.worktree.repoRoot,
				baseSha: created.worktree.baseSha,
			},
		});
		activeDaemons.push(daemon);
		await daemon.start();
		await daemon.stop("done");

		const removed = await removeBgSession({ agentDir, target: "bg-wt1" });
		expect(removed.ok).toBe(true);
		if (removed.ok) expect(removed.worktreeRemoved).toBe(true);
		expect(existsSync(created.worktree.dir)).toBe(false);
		expect(existsSync(sessionFile)).toBe(true);
	});
});
