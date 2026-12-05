// The temporary test directory (created before and removed after each test) shared by the built-in tool tests of this directory.

import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, vi } from "vitest";

export let testDir: string;

beforeEach(() => {
	// Unique across the test files that share this support and run in parallel workers (a timestamp collided).
	testDir = mkdtempSync(join(tmpdir(), "coding-agent-test-"));
});

afterEach(() => {
	vi.restoreAllMocks();
	// Clean up test directory
	rmSync(testDir, { recursive: true, force: true });
});
