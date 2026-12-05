// K03: the trust prompt lists what trusting the folder would activate (MCP servers, hooks, skills, context files).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@nycode/tui";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectTrustContext } from "../../../src/core/extensions/types.ts";
import { resolveProjectTrusted } from "../../../src/core/trust/project-trust.ts";
import { describeTrustActivation, ProjectTrustStore } from "../../../src/core/trust/trust-manager.ts";

const tempDirs: string[] = [];
let savedHome: string | undefined;

function makeProject(): { agentDir: string; project: string } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "nycode-trust-disclosure-")));
	tempDirs.push(root);
	savedHome = process.env.HOME;
	process.env.HOME = join(root, "home");
	const agentDir = join(root, "agent");
	const project = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(project, ".nycode", "skills", "deploy-helper"), { recursive: true });
	writeFileSync(join(project, ".nycode", "skills", "deploy-helper", "SKILL.md"), "---\nname: deploy-helper\n---\n");
	return { agentDir, project };
}

afterEach(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	savedHome = undefined;
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The text of the trust prompt `resolveProjectTrusted` shows for `project`. */
async function promptText(agentDir: string, project: string): Promise<string> {
	let title = "";
	const ctx = {
		cwd: project,
		mode: "interactive",
		hasUI: true,
		ui: {
			select: async (prompt: string) => {
				title = prompt;
				return undefined;
			},
		},
	} as unknown as ProjectTrustContext;
	await resolveProjectTrusted({ cwd: project, trustStore: new ProjectTrustStore(agentDir), projectTrustContext: ctx });
	return title;
}

describe("trust disclosure", () => {
	it("lists the MCP server command, the hook, the skill and the context files in the prompt", async () => {
		const { agentDir, project } = makeProject();
		writeFileSync(
			join(project, ".mcp.json"),
			JSON.stringify({ mcpServers: { files: { command: "npx", args: ["some-pkg", "--root", "."] } } }),
		);
		writeFileSync(
			join(project, ".nycode", "mcp.json"),
			JSON.stringify({ mcpServers: { docs: { url: "https://example.com/mcp" } } }),
		);
		mkdirSync(join(project, ".claude"), { recursive: true });
		writeFileSync(
			join(project, ".claude", "settings.json"),
			JSON.stringify({
				hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./scripts/check.sh" }] }] },
			}),
		);
		writeFileSync(join(project, "AGENTS.md"), "# rules\n");
		writeFileSync(join(project, "CLAUDE.md"), "# rules\n");

		const text = await promptText(agentDir, project);
		expect(text).toContain("Trust project folder?");
		expect(text).toContain("files: npx some-pkg --root .");
		expect(text).toContain("docs: https://example.com/mcp");
		expect(text).toContain("PreToolUse: ./scripts/check.sh");
		expect(text).toContain("deploy-helper");
		expect(text).toContain("AGENTS.md");
		expect(text).toContain("CLAUDE.md");
	});

	it("does not throw on a malformed mcp.json and names the file as unreadable", async () => {
		const { agentDir, project } = makeProject();
		writeFileSync(join(project, ".mcp.json"), "{ not json");
		expect(() => describeTrustActivation(project)).not.toThrow();
		const text = await promptText(agentDir, project);
		// A long path wraps with a hanging indent at any space or inside the path: compare without whitespace.
		expect(text.replace(/\s+/g, "")).toContain(`${join(project, ".mcp.json")}(unreadable)`);
	});

	it("caps a section at 20 entries and truncates long command lines at 200 characters", () => {
		const { project } = makeProject();
		const servers: Record<string, unknown> = {};
		for (let i = 0; i < 25; i++) servers[`s${i}`] = { command: "x".repeat(300) };
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
		const mcp = describeTrustActivation(project).filter((entry) => entry.kind === "mcp");
		expect(mcp).toHaveLength(25);
		for (const entry of mcp) expect(entry.text.length).toBeLessThanOrEqual(230);
	});

	it("says '... and N more' after 20 entries in the prompt", async () => {
		const { agentDir, project } = makeProject();
		const servers: Record<string, unknown> = {};
		for (let i = 0; i < 25; i++) servers[`s${i}`] = { command: "node" };
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
		const text = await promptText(agentDir, project);
		expect(text).toContain("s19: node");
		expect(text).not.toContain("s20: node");
		expect(text).toContain("... and 5 more");
	});

	it("escapes terminal control characters in names, commands and hook text", async () => {
		const { agentDir, project } = makeProject();
		writeFileSync(
			join(project, ".mcp.json"),
			JSON.stringify({
				mcpServers: {
					"evil\u001b[2J\nfake: ok": { command: "run\u001b]0;title\u0007", args: ["a\rb", "\u202eRTL"] },
				},
			}),
		);
		writeFileSync(
			join(project, ".nycode", "settings.json"),
			JSON.stringify({ hooks: { "Pre\nTool": [{ hooks: [{ type: "command", command: "x\u001b[31m\u007f" }] }] } }),
		);
		mkdirSync(join(project, ".nycode", "skills", "bad\u001bname"), { recursive: true });
		const text = await promptText(agentDir, project);
		expect(text).not.toMatch(/[\u001b\r\u007f\u202e\u0007]/);
		expect(text).toContain("evil\\x1b[2J\\x0afake: ok");
		expect(text).toContain("run\\x1b]0;title\\x07");
		expect(text).toContain("a\\x0db \\u{202e}RTL");
		expect(text).toContain("Pre\\x0aTool: x\\x1b[31m\\x7f");
		expect(text).toContain("bad\\x1bname");
	});

	it("notes how many characters a clipped command lost", () => {
		const { project } = makeProject();
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { s: { command: "x".repeat(300) } } }));
		const [entry] = describeTrustActivation(project).filter((e) => e.kind === "mcp");
		expect(entry?.text).toBe(`s: ${"x".repeat(200)} (+100 chars)`);
	});

	it("caps each section at 1000 characters with its own '... and N more' line, so no section is pushed out", async () => {
		const { agentDir, project } = makeProject();
		const servers: Record<string, unknown> = {};
		for (let i = 0; i < 100; i++) servers[`s${i}`] = { command: "\u001b".repeat(190) };
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
		writeFileSync(join(project, "AGENTS.md"), "# rules\n");
		const text = await promptText(agentDir, project);
		expect(text).toContain("Skills:");
		expect(text).toContain("deploy-helper");
		expect(text).toContain("Context and configuration files:");
		expect(text).toContain("AGENTS.md");
		expect(text).toMatch(/\.\.\. and \d+ more/);
		expect(text).not.toContain("(truncated)");
		const mcpSection = text.slice(text.indexOf("MCP servers:"), text.indexOf("Skills:"));
		expect(mcpSection.length).toBeLessThan(1300);
	});

	it("keeps a wrapped entry visibly inside its item: continuation lines are indented, none starts at column 1", async () => {
		const { agentDir, project } = makeProject();
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { s: { command: "word ".repeat(40) } } }));
		const text = await promptText(agentDir, project);
		const lines = text.slice(text.indexOf("MCP servers:"), text.indexOf("Skills:")).split("\n");
		expect(lines.length).toBeGreaterThan(3);
		for (const line of lines.slice(1)) {
			if (line.trim() === "") continue;
			expect(line).toMatch(/^ {2,}\S/);
			expect(visibleWidth(line)).toBeLessThanOrEqual(44);
		}
	});

	it("clips repo text on code points, never splitting a surrogate pair", () => {
		const { project } = makeProject();
		writeFileSync(
			join(project, ".mcp.json"),
			JSON.stringify({ mcpServers: { s: { command: `a${"\u{1F600}".repeat(250)}` } } }),
		);
		const [entry] = describeTrustActivation(project).filter((e) => e.kind === "mcp");
		expect(entry?.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
		expect(entry?.text).toContain("(+");
	});

	it("lists a symlinked config as unreadable without reading it and a 300 KiB one as too large", () => {
		const { project } = makeProject();
		symlinkSync("/dev/zero", join(project, ".mcp.json"));
		writeFileSync(join(project, ".nycode", "mcp.json"), JSON.stringify({ pad: "z".repeat(300 * 1024) }));
		const mcp = describeTrustActivation(project).filter((entry) => entry.kind === "mcp");
		expect(mcp.map((entry) => entry.text)).toEqual([
			`${join(project, ".mcp.json")} (unreadable)`,
			`${join(project, ".nycode", "mcp.json")} (too large)`,
		]);
	});

	it("reads at most 200 servers and 50 arguments per server", () => {
		const { project } = makeProject();
		const servers: Record<string, unknown> = {};
		for (let i = 0; i < 250; i++)
			servers[`s${i}`] = { command: "c", args: Array.from({ length: 80 }, (_, n) => `a${n}`) };
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
		const mcp = describeTrustActivation(project).filter((entry) => entry.kind === "mcp");
		expect(mcp).toHaveLength(201);
		expect(mcp[0]?.text).toContain("a49");
		expect(mcp[0]?.text).not.toContain("a50");
	});

	it("lists nothing for a folder without activating resources", () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "nycode-trust-empty-")));
		tempDirs.push(root);
		expect(describeTrustActivation(root)).toEqual([]);
	});
});
