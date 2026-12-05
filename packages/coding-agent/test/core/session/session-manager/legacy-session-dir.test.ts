import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../../src/config.ts";
import { encodeLegacySessionDirName, scanForCwd } from "../../../../src/core/cwd-switch/finders.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { runMigrations } from "../../../../src/migrations.ts";

describe("legacy session directory (--slug--) stays readable", () => {
	let agentDir: string;
	const prev = process.env[ENV_AGENT_DIR];
	const cwd = path.resolve("/tmp/nycode-legacy-cwd-test");

	beforeEach(() => {
		agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-legacy-dir-"));
		process.env[ENV_AGENT_DIR] = agentDir;
	});
	afterEach(() => {
		if (prev === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = prev;
		fs.rmSync(agentDir, { recursive: true, force: true });
	});

	const legacyDir = () => path.join(agentDir, "sessions", encodeLegacySessionDirName(cwd));

	it("scanForCwd finds a header-less-cwd session in the legacy dir", () => {
		fs.mkdirSync(legacyDir(), { recursive: true });
		const file = path.join(legacyDir(), "s.jsonl");
		fs.writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: "legacy-1", timestamp: "t" })}\n`);
		expect(scanForCwd(cwd).map((s) => s.path)).toEqual([file]);
		// another cwd does not see it
		expect(scanForCwd(path.resolve("/tmp/other-cwd"))).toEqual([]);
	});

	it("a session opened from the legacy dir counts as the default session dir", () => {
		fs.mkdirSync(legacyDir(), { recursive: true });
		const file = path.join(legacyDir(), "s.jsonl");
		fs.writeFileSync(
			file,
			`${JSON.stringify({ type: "session", version: 3, id: "legacy-2", timestamp: "t", cwd })}\n`,
		);
		expect(SessionManager.open(file, undefined, cwd).usesDefaultSessionDir()).toBe(true);
		const elsewhere = path.join(agentDir, "custom");
		fs.mkdirSync(elsewhere);
		expect(SessionManager.create(cwd, elsewhere).usesDefaultSessionDir()).toBe(false);
	});

	it("fresh install does not create keybindings.json", () => {
		runMigrations(agentDir);
		expect(fs.existsSync(path.join(agentDir, "keybindings.json"))).toBe(false);
	});
});
