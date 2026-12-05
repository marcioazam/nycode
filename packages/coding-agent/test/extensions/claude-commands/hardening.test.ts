import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionCommandContext } from "../../../src/core/extensions/types.ts";
import { parseCommandFile } from "../../../src/extensions/_shared/commands/command-file.ts";
import type { InstalledPlugin } from "../../../src/extensions/_shared/settings/plugins.ts";
import {
	expandCommand,
	pluginCommands,
	shellExecutionDisabled,
} from "../../../src/extensions/claude-commands/expand.ts";
import claudeCommandsExtension, {
	type SlashCommandEntry,
	slashCommandBudget,
	slashCommandToolDescription,
} from "../../../src/extensions/claude-commands/index.ts";

type Handler = (...args: never[]) => unknown;

let tmpDir: string;

beforeEach(() => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-cmd-hardening-"));
	vi.stubEnv("HOME", tmpDir);
	vi.stubEnv("USERPROFILE", tmpDir);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("claude-commands hardening", () => {
	it("does not leak Object.prototype properties through user_config placeholders", async () => {
		const cfg = (key: string) => ["$", `{user_config.${key}}`].join("");
		const parsed = parseCommandFile(`---\ndescription: test\n---\n${cfg("toString")}|${cfg("token")}\n`);
		const runner = { exec: vi.fn(async () => ({ stdout: "", stderr: "", code: 0 })) };
		const expanded = await expandCommand(
			runner,
			parsed,
			"",
			{ cwd: tmpDir },
			path.join(tmpDir, "cmd.md"),
			{
				root: tmpDir,
				dataDir: tmpDir,
				userConfig: { token: "ok" },
			},
			{ allowShell: false },
		);

		expect(expanded).toBe("|ok");
	});

	it("ignores non-string entries in plugin manifest.commands instead of coercing them", () => {
		const pluginRoot = path.join(tmpDir, "plugin");
		const nullDir = path.join(pluginRoot, "null");
		const realDir = path.join(pluginRoot, "commands");
		fs.mkdirSync(nullDir, { recursive: true });
		fs.mkdirSync(realDir, { recursive: true });
		fs.writeFileSync(path.join(nullDir, "bogus.md"), "---\ndescription: bogus\n---\nbogus\n");
		fs.writeFileSync(path.join(realDir, "real.md"), "---\ndescription: real\n---\nreal\n");

		const plugin: InstalledPlugin = {
			name: "demo",
			root: pluginRoot,
			dataDir: path.join(tmpDir, "data"),
			enablementKeys: { qualified: "demo@local", directory: "demo" },
			manifest: {
				name: "demo",
				commands: [null, 123, "commands"],
			},
		};

		const discovered = pluginCommands([plugin]);
		expect(discovered.map((c) => c.name)).toEqual(["demo:real"]);
	});

	it("treats valid JSON null or non-object settings.json as false without warning about invalid JSON", () => {
		const claudeDir = path.join(tmpDir, ".claude");
		fs.mkdirSync(claudeDir, { recursive: true });
		fs.writeFileSync(path.join(claudeDir, "settings.json"), "null");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		expect(shellExecutionDisabled(tmpDir, tmpDir, false)).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});

	it("does not read Object.prototype on pendingPathRules during tool_call checks", async () => {
		const cmdDir = path.join(tmpDir, ".nycode", "agent", "commands");
		fs.mkdirSync(cmdDir, { recursive: true });
		fs.writeFileSync(
			path.join(cmdDir, "scoped.md"),
			"---\ndescription: scoped\nallowed-tools: Read(docs/**)\n---\nCheck docs\n",
		);

		const events = new Map<string, Handler>();
		const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
		const fake = {
			on: (event: string, handler: Handler) => void events.set(event, handler),
			registerCommand: (
				name: string,
				options: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> },
			) => void commands.set(name, options),
			registerTool: vi.fn(),
			sendUserMessage: vi.fn(),
			exec: vi.fn(async () => ({ stdout: "", stderr: "", code: 0 })),
			getActiveTools: () => ["read"],
			setActiveTools: vi.fn(),
			setModel: vi.fn(),
			setThinkingLevel: vi.fn(),
		} as unknown as ExtensionAPI;

		claudeCommandsExtension(fake);
		const base = { cwd: tmpDir, isProjectTrusted: () => false };
		await (events.get("session_start") as (e: unknown, c: unknown) => Promise<void>)({}, { ...base, hasUI: true });
		const scoped = commands.get("scoped");
		expect(scoped).toBeDefined();
		await scoped?.handler("", {
			...base,
			hasUI: true,
			isIdle: () => true,
			ui: { notify: vi.fn() },
		} as unknown as ExtensionCommandContext);

		const toolCall = events.get("tool_call") as (event: unknown, ctx: unknown) => unknown;
		expect(() => toolCall({ toolName: "toString", input: {} }, base)).not.toThrow();
		expect(toolCall({ toolName: "toString", input: {} }, base)).toBeUndefined();
	});

	it("cancels the print-mode start poll timer when agent_settled wins and unblocks on session_shutdown", async () => {
		vi.useFakeTimers();
		const cmdDir = path.join(tmpDir, ".nycode", "agent", "commands");
		fs.mkdirSync(cmdDir, { recursive: true });
		fs.writeFileSync(path.join(cmdDir, "hello.md"), "---\ndescription: hi\n---\nHello\n");

		const events = new Map<string, Handler>();
		const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
		let onDispatched: (() => void) | undefined;
		const nextDispatch = () =>
			new Promise<void>((resolve) => {
				onDispatched = resolve;
			});
		const sendUserMessage = vi.fn(() => {
			onDispatched?.();
			onDispatched = undefined;
		});
		const fake = {
			on: (event: string, handler: Handler) => void events.set(event, handler),
			registerCommand: (
				name: string,
				options: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> },
			) => void commands.set(name, options),
			registerTool: vi.fn(),
			sendUserMessage,
			exec: vi.fn(async () => ({ stdout: "", stderr: "", code: 0 })),
			getActiveTools: () => [],
			setActiveTools: vi.fn(),
			setModel: vi.fn(),
			setThinkingLevel: vi.fn(),
		} as unknown as ExtensionAPI;

		claudeCommandsExtension(fake);
		const base = { cwd: tmpDir, isProjectTrusted: () => false };
		await (events.get("session_start") as (e: unknown, c: unknown) => Promise<void>)({}, { ...base, hasUI: false });
		const hello = commands.get("hello");
		expect(hello).toBeDefined();

		// Case 1: agent_settled fires before isIdle flips to false -> polling timer must be cleared.
		const dispatched1 = nextDispatch();
		const run1 = hello?.handler("", {
			...base,
			hasUI: false,
			isIdle: () => true,
			ui: { notify: vi.fn() },
		} as unknown as ExtensionCommandContext);
		await dispatched1;
		expect(vi.getTimerCount()).toBe(1);
		(events.get("agent_settled") as () => void)();
		await run1;
		expect(vi.getTimerCount()).toBe(0);

		// Case 2: session_shutdown fires mid-run -> pending print-mode handler unblocks instead of hanging.
		const dispatched2 = nextDispatch();
		let settled = false;
		const run2 = hello
			?.handler("", {
				...base,
				hasUI: false,
				isIdle: () => sendUserMessage.mock.calls.length < 2,
				ui: { notify: vi.fn() },
			} as unknown as ExtensionCommandContext)
			.then(() => {
				settled = true;
			});
		await dispatched2;
		await Promise.resolve();
		expect(settled).toBe(false);
		await (events.get("session_shutdown") as () => Promise<void>)();
		await run2;
		expect(settled).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("claude-commands property tests", () => {
	it("slashCommandBudget always returns a finite non-negative integer", () => {
		fc.assert(
			fc.property(
				fc.option(fc.double({ noNaN: false }), { nil: undefined }),
				fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
				(contextWindow, envVal) => {
					const env = envVal === undefined ? {} : { SLASH_COMMAND_TOOL_CHAR_BUDGET: envVal };
					const budget = slashCommandBudget(contextWindow, env);
					expect(Number.isFinite(budget)).toBe(true);
					expect(Number.isInteger(budget)).toBe(true);
					expect(budget).toBeGreaterThanOrEqual(0);
				},
			),
		);
	});

	it("slashCommandToolDescription always lists every command name and respects budget growth", () => {
		const singleLine = (maxLength: number) => fc.string({ maxLength }).map((s) => s.replace(/[\r\n]+/g, " "));
		const entryArb: fc.Arbitrary<SlashCommandEntry> = fc
			.record({
				name: fc.stringMatching(/^[a-z][a-z0-9:-]{0,15}$/),
				description: singleLine(120),
				argumentHint: fc.option(singleLine(30), { nil: undefined }),
				whenToUse: fc.option(singleLine(60), { nil: undefined }),
			})
			.map(({ name, description, argumentHint, whenToUse }) => ({
				name,
				description,
				...(argumentHint !== undefined ? { argumentHint } : {}),
				...(whenToUse !== undefined ? { whenToUse } : {}),
			}));

		fc.assert(
			fc.property(fc.array(entryArb, { maxLength: 25 }), fc.integer({ min: 0, max: 4000 }), (entries, budget) => {
				const out = slashCommandToolDescription(entries, budget);
				const lines = out.split("\n").slice(3);
				expect(lines).toHaveLength(entries.length);
				for (let i = 0; i < entries.length; i++) {
					const entry = entries[i];
					const line = lines[i];
					if (entry === undefined || line === undefined) continue;
					expect(line.startsWith(`/${entry.name}`)).toBe(true);
					if (line !== `/${entry.name}`) {
						expect(line.length).toBeLessThanOrEqual(1536);
					}
				}
				const bareUsed = entries.reduce((sum, e) => sum + e.name.length + 2, 0);
				const actualUsed = lines.reduce((sum, line) => sum + line.length + 1, 0);
				if (bareUsed <= budget) {
					expect(actualUsed).toBeLessThanOrEqual(budget);
				} else {
					expect(actualUsed).toBe(bareUsed);
				}
			}),
		);
	});
});
