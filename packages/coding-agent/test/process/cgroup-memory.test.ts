import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	isCgroupExcluded,
	MIN_CGROUP_MEMORY_BYTES,
	parseMemoryLimit,
	probeCgroupSupport,
	wrapSpawnWithMemoryLimit,
} from "../../src/process/cgroup-memory.ts";
import { cleanupOwnTreeDir, pruneOrphanTreeDirs } from "../../src/process/tree-cleanup.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("cgroup-memory utilities", () => {
	it("parses K/M/G/raw byte sizes and rejects invalid or sub-64MiB values", () => {
		expect(parseMemoryLimit("4G")).toBe(4 * 1024 ** 3);
		expect(parseMemoryLimit("512M")).toBe(512 * 1024 ** 2);
		expect(parseMemoryLimit("64M")).toBe(MIN_CGROUP_MEMORY_BYTES);
		expect(parseMemoryLimit("65536K")).toBe(MIN_CGROUP_MEMORY_BYTES);
		expect(parseMemoryLimit(String(MIN_CGROUP_MEMORY_BYTES))).toBe(MIN_CGROUP_MEMORY_BYTES);
		expect(parseMemoryLimit("32M")).toBeUndefined();
		expect(parseMemoryLimit("0")).toBeUndefined();
		expect(parseMemoryLimit("abc")).toBeUndefined();
		expect(parseMemoryLimit(undefined)).toBeUndefined();
		expect(parseMemoryLimit("1.5G")).toBe(1.5 * 1024 ** 3);
		// A unit that names an Object.prototype member is not a unit.
		expect(parseMemoryLimit("512constructor")).toBeUndefined();
		expect(parseMemoryLimit("512toString")).toBeUndefined();
	});

	it("evaluates CGROUP_EXCLUDE prefixes and wildcard patterns", () => {
		const env = { NYCODE_TOOL_MEMORY_CGROUP_EXCLUDE: "docker, cargo build, npm run *" };
		expect(isCgroupExcluded("docker ps", env)).toBe(true);
		expect(isCgroupExcluded("cargo build --release", env)).toBe(true);
		expect(isCgroupExcluded("npm run test", env)).toBe(true);
		expect(isCgroupExcluded("git status", env)).toBe(false);
	});

	it("wraps spawn with systemd-run when supported and degrades cleanly when unsupported or excluded", () => {
		const env = { CLAUDE_CODE_TOOL_MEMORY_LIMIT: "2G", CLAUDE_CODE_TOOL_MEMORY_CGROUP_EXCLUDE: "docker" };

		const wrapped = wrapSpawnWithMemoryLimit("/bin/bash", ["-c", "echo hi"], env, {
			commandText: "echo hi",
			probe: () => ({ supported: true, method: "systemd-run" }),
		});
		expect(wrapped.wrapped).toBe(true);
		expect(wrapped.command).toBe("systemd-run");
		expect(wrapped.args).toEqual([
			"--user",
			"--scope",
			"--quiet",
			"-p",
			`MemoryMax=${2 * 1024 ** 3}`,
			"--",
			"/bin/bash",
			"-c",
			"echo hi",
		]);

		const excluded = wrapSpawnWithMemoryLimit("/bin/bash", ["-c", "docker build ."], env, {
			commandText: "docker build .",
			probe: () => ({ supported: true, method: "systemd-run" }),
		});
		expect(excluded.wrapped).toBe(false);
		expect(excluded.command).toBe("/bin/bash");

		const reasons: string[] = [];
		const fallback = wrapSpawnWithMemoryLimit("/bin/bash", ["-c", "echo hi"], env, {
			commandText: "echo hi",
			probe: () => ({ supported: false, method: "none", reason: "no dbus" }),
			onUnsupported: (r) => reasons.push(r),
		});
		expect(fallback.wrapped).toBe(false);
		expect(fallback.command).toBe("/bin/bash");
		expect(reasons).toEqual(["no dbus"]);

		const nonLinux = probeCgroupSupport({ platform: "darwin", resetCache: true });
		expect(nonLinux.supported).toBe(false);
	});
});

describe("tree-cleanup utilities", () => {
	it("cleans own root tree dirs when no background runs are live and skips subagents/busy sessions", () => {
		const root = makeTempDir("nycode-tree-");
		const ownDir = join(root, "nycode-subagent-tree-4242-abcd1234");
		const otherDir = join(root, "nycode-subagent-tree-9999-efgh5678");
		mkdirSync(ownDir);
		mkdirSync(otherDir);

		// Subagent must not clean up.
		expect(cleanupOwnTreeDir({ NYCODE_SUBAGENT: "1" }, root, { pid: 4242 })).toBe(0);
		expect(existsSync(ownDir)).toBe(true);

		// Live background run prevents cleanup.
		expect(cleanupOwnTreeDir({}, root, { pid: 4242, hasLiveBackgroundRuns: true })).toBe(0);
		expect(existsSync(ownDir)).toBe(true);

		// Clean root shutdown removes own dir only.
		expect(cleanupOwnTreeDir({}, root, { pid: 4242 })).toBe(1);
		expect(existsSync(ownDir)).toBe(false);
		expect(existsSync(otherDir)).toBe(true);
	});

	it("prunes only dead-PID orphan dirs older than maxAgeMs while keeping live PIDs and recent dirs", () => {
		const root = makeTempDir("nycode-orphan-");
		const now = 1_700_100_000_000;
		const oldSec = (now - 48 * 3600_000) / 1000;
		const freshSec = (now - 1000) / 1000;

		const deadOld = join(root, "nycode-subagent-tree-11111-aaaa1111");
		const aliveOld = join(root, "nycode-subagent-tree-22222-bbbb2222");
		const deadFresh = join(root, "nycode-subagent-tree-33333-cccc3333");
		mkdirSync(deadOld);
		mkdirSync(aliveOld);
		mkdirSync(deadFresh);
		utimesSync(deadOld, oldSec, oldSec);
		utimesSync(aliveOld, oldSec, oldSec);
		utimesSync(deadFresh, freshSec, freshSec);

		const removed = pruneOrphanTreeDirs(root, now, 24 * 3600_000, {
			isAlive: (pid) => pid === 22222,
		});
		expect(removed).toBe(1);
		expect(existsSync(deadOld)).toBe(false);
		expect(existsSync(aliveOld)).toBe(true);
		expect(existsSync(deadFresh)).toBe(true);
	});
});
