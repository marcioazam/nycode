// The temporary agent dir and cwd (set before and removed after each test) shared by the DefaultResourceLoader tests of this directory.

import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";

export let tempDir: string;

export let agentDir: string;

export let cwd: string;

beforeEach(() => {
	tempDir = join(tmpdir(), `rl-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	agentDir = join(tempDir, "agent");
	cwd = join(tempDir, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
	rmSync(tempDir, { recursive: true, force: true });
});
