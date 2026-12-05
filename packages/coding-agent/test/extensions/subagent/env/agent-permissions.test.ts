// Agent `permissions:` frontmatter (audit finding 05): parsed from user agents, ignored for plugin agents, rejected
// when malformed, and carried to the child as NYCODE_AGENT_PERMISSIONS (absent when the agent declares none).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AGENT_PERMISSIONS_ENV } from "../../../../src/core/permissions/rules/agent-layer.ts";
import { childRunEnv } from "../../../../src/extensions/subagent/env/child-env.ts";
import { type AgentConfig, discoverAgents } from "../../../../src/extensions/subagent/registry/agents.ts";

const tmp = mkdtempSync(join(tmpdir(), "agent-permissions-"));
const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
const agentDir = join(tmp, "agent");
const pluginRoot = join(agentDir, "plugins", "cache", "mk", "demo", "1.0.0");
const write = (file: string, text: string): void => {
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text);
};
const agentFile = (name: string, extra: string): string =>
	`---\nname: ${name}\ndescription: d ${name}\n${extra}---\nBody.\n`;

// Each warning prints once per process, so the spy must exist before the first discovery.
const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

beforeAll(() => {
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	write(join(agentDir, "settings.json"), JSON.stringify({ enabledPlugins: { "demo@mk": true } }));
	write(join(pluginRoot, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo" }));
	const rules = "permissions:\n  allow:\n    - Bash(git *)\n  mode: dontAsk\n";
	write(join(pluginRoot, "agents", "plug.md"), agentFile("plug", rules));
	const user = (file: string, extra: string): void =>
		write(join(agentDir, "agents", `${file}.md`), agentFile(file, extra));
	user(
		"git-only",
		"permissions:\n  allow:\n    - Bash(git *)\n    - Read\n  deny:\n    - Bash(git push *)\n  mode: dontAsk\n",
	);
	user("plain", "");
	user("empty-perms", "permissions: {}\n");
	user("bad-mode", "permissions:\n  mode: bypassPermissions\n");
	user("bad-list", "permissions:\n  allow: Bash(git *)\n");
	user("bad-shape", "permissions: yes\n");
	user("summarizer", "maxTurns: 3\nsummarizeOnMaxTurns: true\n");
});

afterAll(() => {
	warn.mockRestore();
	if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
	rmSync(tmp, { recursive: true, force: true });
});

const find = (name: string): AgentConfig | undefined =>
	discoverAgents(tmp, "user").agents.find((agent) => agent.name === name);

describe("permissions frontmatter", () => {
	it("parses rule lists and mode, and puts them in the child env as JSON", () => {
		const agent = find("git-only");
		expect(agent?.permissions).toEqual({
			allow: ["Bash(git *)", "Read"],
			deny: ["Bash(git push *)"],
			mode: "dontAsk",
		});
		expect(JSON.parse(childRunEnv(agent as AgentConfig)[AGENT_PERMISSIONS_ENV] as string)).toEqual(
			agent?.permissions,
		);
	});

	it("leaves the env without the key when the agent declares nothing", () => {
		for (const name of ["plain", "empty-perms"]) {
			const agent = find(name);
			expect(agent).toBeDefined();
			expect(agent?.permissions).toBeUndefined();
			expect(childRunEnv(agent as AgentConfig)).not.toHaveProperty(AGENT_PERMISSIONS_ENV);
		}
	});

	it("rejects an agent whose permissions are malformed instead of running it unrestricted", () => {
		for (const name of ["bad-mode", "bad-list", "bad-shape"]) expect(find(name)).toBeUndefined();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("permissions: field is malformed"));
	});

	it("ignores the field for a plugin agent, as it does permissionMode", () => {
		const agent = find("demo:plug");
		expect(agent).toBeDefined();
		expect(agent?.source).toBe("plugin");
		expect(agent?.permissions).toBeUndefined();
	});

	it("reads summarizeOnMaxTurns as an opt-in flag", () => {
		expect(find("summarizer")).toMatchObject({ maxTurns: 3, summarizeOnMaxTurns: true });
		expect(find("plain")?.summarizeOnMaxTurns).toBeUndefined();
	});
});
