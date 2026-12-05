import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunRegistry } from "../../../src/extensions/run/registry.ts";
import {
	adoptRunningProcess,
	maxRunLogBytes,
	readNew,
	startShell,
	stopRun,
} from "../../../src/extensions/run/shell.ts";

const tempDirs: string[] = [];
const prevMaxLog = process.env.NYCODE_RUN_MAX_LOG_BYTES;
const prevRunsDir = process.env.NYCODE_RUNS_DIR;

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	if (prevMaxLog === undefined) delete process.env.NYCODE_RUN_MAX_LOG_BYTES;
	else process.env.NYCODE_RUN_MAX_LOG_BYTES = prevMaxLog;
	if (prevRunsDir === undefined) delete process.env.NYCODE_RUNS_DIR;
	else process.env.NYCODE_RUNS_DIR = prevRunsDir;
	while (tempDirs.length > 0) {
		try {
			const dir = tempDirs.pop();
			if (dir) rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});

describe("Finding 11: Run log cap, event-driven waitFor, and adoptRunningProcess", () => {
	it("resolves waitFor immediately on finish without 100ms polling delay", async () => {
		const reg = new RunRegistry();
		const rec = reg.add({ name: "fast", command: "true", cwd: process.cwd() });

		const start = Date.now();
		const waiter = reg.waitFor(rec.id, 5_000);
		setTimeout(() => reg.finish(rec, { exitCode: 0 }), 10);
		const done = await waiter;
		const elapsed = Date.now() - start;

		expect(done?.state).toBe("done");
		expect(done?.exitCode).toBe(0);
		expect(elapsed).toBeLessThan(80);
	});

	it("stops a running shell when its log exceeds NYCODE_RUN_MAX_LOG_BYTES", async () => {
		const dir = makeTempDir("nycode-run-cap-");
		process.env.NYCODE_RUNS_DIR = dir;
		process.env.NYCODE_RUN_MAX_LOG_BYTES = "4096";
		expect(maxRunLogBytes()).toBe(4096);

		const reg = new RunRegistry();
		const rec = startShell(reg, {
			command: "sleep 10",
			cwd: dir,
		});
		try {
			// Simulate log overflow past 4096 bytes.
			if (!rec.logPath) throw new Error("expected logPath");
			writeFileSync(rec.logPath, "x".repeat(5000));
			readNew(reg, rec);
			expect(rec.stopRequested).toBe(true);
			expect(rec.stopReason).toContain("NYCODE_RUN_MAX_LOG_BYTES");
			const finished = await reg.waitFor(rec.id, 5_000);
			expect(finished?.state).toBe("stopped");
		} finally {
			if (rec.state === "running") stopRun(reg, rec, { termMs: 100, killMs: 100 });
		}
	});

	it("adopts an already-running child process and captures its output to log + tail", async () => {
		const dir = makeTempDir("nycode-adopt-");
		process.env.NYCODE_RUNS_DIR = dir;
		const reg = new RunRegistry();
		const child = spawn(process.execPath, ["-e", "console.log('after-adopt');"], {
			cwd: dir,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const rec = adoptRunningProcess(reg, child, {
			command: "node -e ...",
			cwd: dir,
			existingOutput: "before-adopt\n",
		});
		const finished = await reg.waitFor(rec.id, 5_000);
		expect(finished?.state).toBe("done");
		expect(finished?.exitCode).toBe(0);
		expect(finished?.tail).toContain("before-adopt");
		expect(finished?.tail).toContain("after-adopt");
		if (!rec.logPath) throw new Error("expected logPath");
		const persisted = readFileSync(rec.logPath, "utf8");
		expect(persisted).toContain("before-adopt");
		expect(persisted).toContain("after-adopt");
	});
});
