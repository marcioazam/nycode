import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import { scanForCwd } from "../../../src/core/cwd-switch/finders.ts";

describe("scanForCwd header cwd comparison", () => {
	let agentDir: string;
	let previousAgentDir: string | undefined;
	const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

	beforeEach(() => {
		agentDir = realpathSync(mkdtempSync(join(tmpdir(), "finders-compare-")));
		previousAgentDir = process.env[ENV_AGENT_DIR];
		process.env[ENV_AGENT_DIR] = agentDir;
		const folder = join(agentDir, "sessions", "elsewhere");
		mkdirSync(folder, { recursive: true });
		const header = {
			type: "session",
			version: 3,
			id: "s1",
			timestamp: "2026-12-01T00:00:00.000Z",
			cwd: "/work/Proj",
		};
		writeFileSync(join(folder, "s1.jsonl"), `${JSON.stringify(header)}\n`);
	});

	afterEach(() => {
		if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
		if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("keeps paths that differ only by case apart on a case-sensitive platform", () => {
		expect(scanForCwd("/work/proj")).toEqual([]);
		expect(scanForCwd("/work/Proj").map((session) => session.id)).toEqual(["s1"]);
	});

	it("matches paths that differ only by case on Windows, as the core session list does", () => {
		Object.defineProperty(process, "platform", { value: "win32" });

		expect(scanForCwd("/work/proj").map((session) => session.id)).toEqual(["s1"]);
	});
});
