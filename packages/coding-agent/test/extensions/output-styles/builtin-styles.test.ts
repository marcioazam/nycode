// The four built-in output styles ship with Nycode as the lowest-precedence source. In Nycode they sat next to the
// extension; embedded, the directory resolves through getBuiltinStylesDir and copy-assets puts it in dist.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getBuiltinStylesDir } from "../../../src/config.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../../src/core/extensions/types.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import outputStylesExtension, { applyStyle, parseStyle } from "../../../src/extensions/output-styles/index.ts";

describe("getBuiltinStylesDir", () => {
	it("holds the four built-in styles", () => {
		const names = fs.readdirSync(getBuiltinStylesDir()).filter((name) => name.endsWith(".md"));
		expect(names.sort()).toEqual(["concise.md", "explanatory.md", "learning.md", "proactive.md"]);
	});
});

describe("output-styles governance, untrusted write guard, Default reset & keepCodingInstructions", () => {
	const dirs: string[] = [];
	const origAgentDir = process.env.NYCODE_CODING_AGENT_DIR;

	afterEach(() => {
		setManagedSettingsPath(undefined);
		if (origAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = origAgentDir;
		while (dirs.length > 0) fs.rmSync(dirs.pop() ?? "", { recursive: true, force: true });
	});

	function createHost() {
		const handlers = new Map<string, (...args: unknown[]) => unknown>();
		const commands = new Map<
			string,
			{
				handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
				getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }>;
			}
		>();
		const api = {
			on: (event: string, fn: (...args: unknown[]) => unknown) => handlers.set(event, fn),
			registerCommand: (name: string, def: unknown) => commands.set(name, def as never),
		} as unknown as ExtensionAPI;
		outputStylesExtension(api);
		return { handlers, commands };
	}

	it("enforces managed outputStyle over user/project/force-for-plugin and blocks /output-style changes", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-outstyle-"));
		dirs.push(root);
		const agentDir = path.join(root, "agent");
		const cwd = path.join(root, "repo");
		const managed = path.join(root, "managed-settings.json");
		fs.mkdirSync(agentDir, { recursive: true });
		fs.mkdirSync(cwd, { recursive: true });
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;
		fs.writeFileSync(managed, JSON.stringify({ outputStyle: "Concise" }));
		setManagedSettingsPath(managed);

		const { handlers, commands } = createHost();
		const notifs: Array<[string, string]> = [];
		const ctx = {
			cwd,
			hasUI: true,
			isProjectTrusted: () => true,
			ui: {
				notify: (m: string, l: string) => notifs.push([m, l]),
				select: async () => undefined,
			},
		} as unknown as ExtensionCommandContext;

		await handlers.get("session_start")?.({}, ctx as unknown as ExtensionContext);
		expect(notifs.some(([m]) => m.includes("Output style: Concise"))).toBe(true);

		await commands.get("output-style")?.handler("Explanatory", ctx);
		expect(notifs.at(-1)?.[0]).toContain("managed policy");
		expect(notifs.at(-1)?.[1]).toBe("warning");
	});

	it("never writes .claude/settings.local.json in untrusted project and supports Default reset via arg & picker", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-outstyle-untrusted-"));
		dirs.push(root);
		const agentDir = path.join(root, "agent");
		const cwd = path.join(root, "untrusted-repo");
		fs.mkdirSync(agentDir, { recursive: true });
		fs.mkdirSync(cwd, { recursive: true });
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;

		const { handlers, commands } = createHost();
		const notifs: Array<[string, string]> = [];
		let nextPick: string | undefined;
		const ctx = {
			cwd,
			hasUI: true,
			isProjectTrusted: () => false,
			ui: {
				notify: (m: string, l: string) => notifs.push([m, l]),
				select: async (_title: string, labels: string[]) => nextPick ?? labels[0],
			},
		} as unknown as ExtensionCommandContext;

		await handlers.get("session_start")?.({}, ctx as unknown as ExtensionContext);
		const cmd = commands.get("output-style")!;

		// Autocomplete includes Default.
		const completions = cmd.getArgumentCompletions?.("def") ?? [];
		expect(completions.map((c) => c.value)).toContain("Default");

		// Selecting Concise in untrusted project writes to user settings, NOT repo .claude/settings.local.json.
		await cmd.handler("Concise", ctx);
		expect(fs.existsSync(path.join(cwd, ".claude", "settings.local.json"))).toBe(false);
		const userSettingsPath = path.join(agentDir, "settings.json");
		expect(JSON.parse(fs.readFileSync(userSettingsPath, "utf-8")).outputStyle).toBe("Concise");

		// Resetting to Default removes outputStyle key and clears output_style section next turn.
		await cmd.handler("default", ctx);
		expect(JSON.parse(fs.readFileSync(userSettingsPath, "utf-8")).outputStyle).toBeUndefined();

		const sections: Record<string, string> = { output_style: "old" };
		const res = handlers.get("before_agent_start")?.({
			systemPrompt: "base",
			systemPromptOptions: { sections },
		});
		expect(res).toBeUndefined();
		expect(sections.output_style).toBeUndefined();

		// Interactive picker offers Default first and resets cleanly.
		await cmd.handler("Concise", ctx);
		nextPick = undefined; // picks labels[0] which is Default
		await cmd.handler("", ctx);
		expect(JSON.parse(fs.readFileSync(userSettingsPath, "utf-8")).outputStyle).toBeUndefined();
	});

	it("applyStyle replaces XML-wrapped default coding instructions up to </docs> when keepCodingInstructions is false", () => {
		const style = parseStyle("---\nname: Coach\nkeep-coding-instructions: false\n---\nTeach clearly.", "Coach");
		const prompt = "<preamble>Coding</preamble>\n<docs>Docs</docs>\n<context>AGENTS.md</context>";
		const out = applyStyle(prompt, style);
		expect(out).toBe("## Output Style: Coach\n\nTeach clearly.\n<context>AGENTS.md</context>");
	});
});
