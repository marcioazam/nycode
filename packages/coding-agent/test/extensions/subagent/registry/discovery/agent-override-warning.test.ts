import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../../../../src/config.ts";
import { discoverAgents } from "../../../../../src/extensions/subagent/registry/agents.ts";

describe("user agent with the name of a built-in", () => {
	let root: string;
	let previousAgentDir: string | undefined;
	let warn: MockInstance<typeof console.warn>;

	function writeAgent(name: string, extra: string): string {
		const dir = join(root, "agent", "agents");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${name}.md`);
		writeFileSync(file, `---\nname: ${name}\ndescription: custom ${name}\n${extra}---\nBody\n`);
		return file;
	}
	const warnings = () => warn.mock.calls.map((call) => String(call[0])).filter((m) => m.includes("built-in"));

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "nycode-agent-override-"));
		previousAgentDir = process.env[ENV_AGENT_DIR];
		process.env[ENV_AGENT_DIR] = join(root, "agent");
		warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => {
		warn.mockRestore();
		if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previousAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	it("still replaces the built-in and warns once naming both files", () => {
		const file = writeAgent("Explore", "");
		const first = discoverAgents(root, "user");
		const explore = first.agents.find((agent) => agent.name === "Explore");
		expect(explore?.source).toBe("user");
		expect(explore?.filePath).toBe(file);
		const messages = warnings();
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain(file);
		expect(messages[0]).toMatch(/Explore\.md/);
		expect(messages[0]).toContain("override: true");
		// A second discovery of the same files does not repeat it.
		discoverAgents(root, "user");
		expect(warnings()).toHaveLength(1);
	});

	it("stays silent with override: true, and for names that are not built-in", () => {
		writeAgent("Plan", "override: true\n");
		writeAgent("my-own-agent", "");
		const result = discoverAgents(root, "user");
		expect(result.agents.find((agent) => agent.name === "Plan")?.source).toBe("user");
		expect(warnings()).toHaveLength(0);
	});
});
