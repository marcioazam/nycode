// Regression test for S02R3-3: startShell must not leave a phantom running entry in
// RunRegistry when opening the log file fails (e.g. unwritable NYCODE_RUNS_DIR).
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_LIVE, RunRegistry } from "../../../src/extensions/run/registry.ts";
import { startShell } from "../../../src/extensions/run/shell.ts";

describe("startShell log-open failure cleanup (S02R3-3)", () => {
	const savedRunsDir = process.env.NYCODE_RUNS_DIR;
	let tmp: string;
	let unwritableDir: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "run-shell-log-err-"));
		unwritableDir = join(tmp, "readonly-runs");
		mkdirSync(unwritableDir, { mode: 0o500 });
		chmodSync(unwritableDir, 0o500);
		process.env.NYCODE_RUNS_DIR = unwritableDir;
	});

	afterEach(() => {
		if (savedRunsDir === undefined) delete process.env.NYCODE_RUNS_DIR;
		else process.env.NYCODE_RUNS_DIR = savedRunsDir;
		try {
			chmodSync(unwritableDir, 0o700);
		} catch {
			// best effort cleanup
		}
		rmSync(tmp, { recursive: true, force: true });
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"throws without leaving a phantom running entry and can be repeated past MAX_LIVE",
		() => {
			const reg = new RunRegistry();

			for (let i = 0; i < MAX_LIVE + 2; i++) {
				expect(() => startShell(reg, { command: "echo hi", cwd: tmp })).toThrow(/EACCES|permission denied/i);
				expect(reg.liveShells()).toEqual([]);
				expect(reg.snapshot().filter((r) => r.state === "running")).toEqual([]);
			}
		},
	);
});
