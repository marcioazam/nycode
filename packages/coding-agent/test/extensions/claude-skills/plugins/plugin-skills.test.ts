// Upstream parity (1.10.0): plugin skills keep Claude Code's namespace. They are not handed to the skill loader
// (which names them `/skill:<dir>`); they register as `/<plugin>:<skill>` and expand with the plugin's variables.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import skillsExtension, { skillDirs } from "../../../../src/extensions/claude-skills/index.ts";
import { findPluginSkill, pluginSkills } from "../../../../src/extensions/claude-skills/plugin-skills.ts";

const tmp = mkdtempSync(join(tmpdir(), "plugin-skills-"));
const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
const agentDir = join(tmp, "agent");
const root = join(agentDir, "plugins", "cache", "mk", "demo", "1.0.0");
const write = (file: string, text: string): void => {
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text);
};

beforeAll(() => {
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	write(join(agentDir, "settings.json"), JSON.stringify({ enabledPlugins: { "demo@mk": true } }));
	write(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo" }));
	write(
		join(root, "skills", "hello", "SKILL.md"),
		`---\ndescription: diz oi\n---\nOi $ARGUMENTS de $${"{"}CLAUDE_PLUGIN_ROOT}\n`,
	);
	write(join(root, "skills", "dir-name", "SKILL.md"), "---\nname: own-name\ndescription: d\n---\ncorpo\n");
	write(join(root, "skills", "private", "SKILL.md"), "---\ndescription: d\ndisable-model-invocation: true\n---\nx\n");
});
afterAll(() => {
	if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
	rmSync(tmp, { recursive: true });
});

describe("plugin skills", () => {
	it("are named plugin:skill, with the directory as an alias when the frontmatter renames it", () => {
		const skills = pluginSkills(join(tmp, "home"));
		expect(skills.map((s) => s.name).sort()).toEqual(["demo:hello", "demo:own-name", "demo:private"]);
		expect(findPluginSkill(skills, "demo:dir-name")?.name).toBe("demo:own-name");
	});

	it("are no longer handed to the skill loader", () => {
		expect(skillDirs(tmp, join(tmp, "home"), false).some((dir) => dir.startsWith(root))).toBe(false);
	});

	it("register /plugin:skill, expand with the plugin variables, and list model-invocable ones in unified skill tool", async () => {
		const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
		const tools: Array<{ name: string; description: string; execute: (...a: unknown[]) => Promise<unknown> }> = [];
		const sent: string[] = [];
		const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
		const api = {
			on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
				const list = handlers.get(name) ?? [];
				list.push(handler);
				handlers.set(name, list);
			},
			events: { on: () => () => {}, emit: () => {} },
			registerCommand: (name: string, spec: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
				commands.set(name, spec),
			registerTool: (tool: (typeof tools)[number]) => tools.push(tool),
			getCommands: () => [],
			sendUserMessage: (text: string) => sent.push(text),
			getSettings: () => ({}),
		};
		skillsExtension(api as unknown as ExtensionAPI);
		const ctx = {
			cwd: tmp,
			hasUI: false,
			isIdle: () => true,
			ui: { notify() {} },
			sessionManager: { getEntries: () => [], getBranch: () => [] },
			isProjectTrusted: () => false,
		};
		for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
		expect([...commands.keys()].filter((name) => name.includes(":")).sort()).toEqual([
			"demo:hello",
			"demo:own-name",
			"demo:private",
		]);
		await commands.get("demo:hello")?.handler("mundo", ctx);
		expect(sent[0]).toContain(`Oi mundo de ${root}`);
		const tool = tools.find((t) => t.name === "skill");
		expect(tool?.description).toContain("/demo:hello");
		expect(tool?.description).not.toContain("/demo:private");
		const viaCommand = (await tool?.execute("id", { command: "/demo:dir-name" }, undefined, undefined, ctx)) as {
			content: Array<{ text: string }>;
		};
		expect(viaCommand.content[0]?.text).toContain("corpo");
		const viaSkill = (await tool?.execute("id2", { skill: "demo:dir-name" }, undefined, undefined, ctx)) as {
			content: Array<{ text: string }>;
		};
		expect(viaSkill.content[0]?.text).toContain("corpo");
	});

	it("ignores symlinked skill directories and SKILL.md files that escape the plugin root", () => {
		const outside = join(tmp, "outside-secret");
		mkdirSync(join(outside, "escaped-dir"), { recursive: true });
		writeFileSync(join(outside, "escaped-dir", "SKILL.md"), "---\ndescription: leaked dir\n---\nSECRET_DIR\n");
		writeFileSync(join(outside, "secret.md"), "---\ndescription: leaked file\n---\nSECRET_FILE\n");

		const symlinkDir = join(root, "skills", "escape-dir");
		const symlinkFileDir = join(root, "skills", "escape-file");
		mkdirSync(symlinkFileDir, { recursive: true });
		symlinkSync(join(outside, "escaped-dir"), symlinkDir);
		symlinkSync(join(outside, "secret.md"), join(symlinkFileDir, "SKILL.md"));

		try {
			const names = pluginSkills(join(tmp, "home")).map((skill) => skill.name);
			expect(names).not.toContain("demo:escape-dir");
			expect(names).not.toContain("demo:escape-file");
		} finally {
			rmSync(symlinkDir, { recursive: true, force: true });
			rmSync(symlinkFileDir, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});
});
