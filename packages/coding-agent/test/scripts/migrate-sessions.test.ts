import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT_PATH = resolve(import.meta.dirname, "../../scripts/migrate-sessions.sh");

describe.skipIf(process.platform === "win32")("migrate-sessions.sh", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("continues past skipped files and migrates all valid sessions under set -e", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "nycode-migrate-sessions-"));
		tempDirs.push(agentDir);

		writeFileSync(join(agentDir, "01-invalid.jsonl"), "not-json\n");
		writeFileSync(
			join(agentDir, "02-first.jsonl"),
			`${JSON.stringify({ type: "session", version: 3, id: "s1", cwd: "/tmp/proj-one" })}\n`,
		);
		writeFileSync(
			join(agentDir, "03-second.jsonl"),
			`${JSON.stringify({ type: "session", version: 3, id: "s2", cwd: "/tmp/proj-two" })}\n`,
		);

		const result = spawnSync("bash", [SCRIPT_PATH], {
			env: { ...process.env, NYCODE_AGENT_DIR: agentDir },
			encoding: "utf8",
		});

		expect(result.status).toBe(0);
		expect(result.stdout).toContain("Migrated: 2");
		expect(result.stdout).toContain("Skipped:  1");
		expect(existsSync(join(agentDir, "01-invalid.jsonl"))).toBe(true);
		expect(existsSync(join(agentDir, "02-first.jsonl"))).toBe(false);
		expect(existsSync(join(agentDir, "03-second.jsonl"))).toBe(false);
		expect(existsSync(join(agentDir, "sessions", "--tmp-proj-one--", "02-first.jsonl"))).toBe(true);
		expect(existsSync(join(agentDir, "sessions", "--tmp-proj-two--", "03-second.jsonl"))).toBe(true);
	});

	it("counts multiple valid sessions in --dry-run mode without moving them", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "nycode-migrate-sessions-dry-"));
		tempDirs.push(agentDir);

		writeFileSync(
			join(agentDir, "01-a.jsonl"),
			`${JSON.stringify({ type: "session", version: 3, id: "s1", cwd: "/tmp/proj-a" })}\n`,
		);
		writeFileSync(
			join(agentDir, "02-b.jsonl"),
			`${JSON.stringify({ type: "session", version: 3, id: "s2", cwd: "/tmp/proj-b" })}\n`,
		);

		const result = spawnSync("bash", [SCRIPT_PATH, "--dry-run"], {
			env: { ...process.env, NYCODE_AGENT_DIR: agentDir },
			encoding: "utf8",
		});

		expect(result.status).toBe(0);
		expect(result.stdout).toContain("Migrated: 2");
		expect(result.stdout).toContain("Skipped:  0");
		expect(existsSync(join(agentDir, "01-a.jsonl"))).toBe(true);
		expect(existsSync(join(agentDir, "02-b.jsonl"))).toBe(true);
	});
});
