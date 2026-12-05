// Regression tests for S02R0-008: slash commands with allowed-tools / model / effort overrides
// must restore tool scope and turn overrides immediately when setup or sendUserMessage fails
// before a turn can ever reach agent_settled.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionCommandContext } from "../../../src/core/extensions/types.ts";
import claudeCommandsExtension from "../../../src/extensions/claude-commands/index.ts";

type Handler = (...args: never[]) => unknown;

let home: string;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-commands-restore-"));
	fs.mkdirSync(path.join(home, ".nycode", "agent", "commands"), { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	fs.rmSync(home, { recursive: true });
});

function writeCommand(name: string, frontmatter: string, body: string): void {
	fs.writeFileSync(
		path.join(home, ".nycode", "agent", "commands", `${name}.md`),
		`---\ndescription: test\n${frontmatter}\n---\n${body}\n`,
	);
}

interface ModelStub {
	id: string;
	provider: string;
	name: string;
}

const SESSION_MODEL: ModelStub = { id: "claude-sonnet-4", provider: "anthropic", name: "Sonnet" };
const OVERRIDE_MODEL: ModelStub = { id: "claude-opus-4", provider: "anthropic", name: "Opus" };

async function loadHarness(options: {
	command: string;
	setModel?: (model: ModelStub) => Promise<boolean>;
	sendUserMessage?: (text: string) => void;
}) {
	const events = new Map<string, Handler>();
	const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
	let activeTools = ["read", "edit", "write", "bash"];
	let currentModel: ModelStub = SESSION_MODEL;
	let thinkingLevel = "medium";

	const setModel = vi.fn(async (model: ModelStub) => {
		if (options.setModel) return options.setModel(model);
		currentModel = model;
		return true;
	});
	const setThinkingLevel = vi.fn((level: string) => {
		thinkingLevel = level;
	});
	const sendUserMessage = vi.fn((text: string) => {
		options.sendUserMessage?.(text);
	});

	const fake = {
		on: (event: string, handler: Handler) => void events.set(event, handler),
		registerCommand: (
			name: string,
			spec: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> },
		) => void commands.set(name, spec),
		registerTool: vi.fn(),
		sendUserMessage,
		exec: vi.fn(async () => ({ stdout: "", stderr: "", code: 0 })),
		getActiveTools: () => [...activeTools],
		setActiveTools: (tools: string[]) => {
			activeTools = [...tools];
		},
		setModel,
		setThinkingLevel,
	} as unknown as ExtensionAPI;

	claudeCommandsExtension(fake);
	const baseCtx = {
		cwd: home,
		hasUI: true,
		isIdle: () => true,
		isProjectTrusted: () => false,
		ui: { notify: vi.fn() },
		get model() {
			return currentModel;
		},
		get thinkingLevel() {
			return thinkingLevel;
		},
		modelRegistry: {
			getAvailable: () => [SESSION_MODEL, OVERRIDE_MODEL],
		},
	};
	await (events.get("session_start") as (e: unknown, c: unknown) => Promise<void>)({}, baseCtx);
	const registered = commands.get(options.command);
	if (!registered) throw new Error(`command ${options.command} was not registered`);

	return {
		run: () => registered.handler("", baseCtx as unknown as ExtensionCommandContext),
		settle: () => (events.get("agent_settled") as () => void)(),
		toolCall: (toolName: string, input: Record<string, unknown>) =>
			(events.get("tool_call") as (e: unknown, c: unknown) => unknown)({ toolName, input }, baseCtx),
		getActiveTools: () => [...activeTools],
		getModel: () => currentModel,
		getThinkingLevel: () => thinkingLevel,
		setModel,
		setThinkingLevel,
		sendUserMessage,
	};
}

describe("S02R0-008: slash command override rollback on failure", () => {
	it("restores allowed-tools and bash scope immediately when setModel rejects before sendUserMessage", async () => {
		writeCommand("scoped", "allowed-tools: Read, Bash(git status)\nmodel: claude-opus-4", "Check status");
		const h = await loadHarness({
			command: "scoped",
			setModel: async () => {
				throw new Error("model auth failed");
			},
		});

		await expect(h.run()).rejects.toThrow("model auth failed");

		expect(h.sendUserMessage).not.toHaveBeenCalled();
		expect(h.getActiveTools()).toEqual(["read", "edit", "write", "bash"]);
		expect(h.toolCall("bash", { command: "echo hi" })).toBeUndefined();
	});

	it("restores tools, model, and effort when sendUserMessage throws", async () => {
		writeCommand("fail-send", "allowed-tools: Read\nmodel: claude-opus-4\neffort: high", "Do work");
		const h = await loadHarness({
			command: "fail-send",
			sendUserMessage: () => {
				throw new Error("dispatch failed");
			},
		});

		await expect(h.run()).rejects.toThrow("dispatch failed");

		expect(h.getActiveTools()).toEqual(["read", "edit", "write", "bash"]);
		expect(h.getModel().id).toBe(SESSION_MODEL.id);
		expect(h.getThinkingLevel()).toBe("medium");
	});

	it("keeps restrictions armed until agent_settled when dispatch succeeds", async () => {
		writeCommand("ok", "allowed-tools: Read\nmodel: claude-opus-4\neffort: high", "Do work");
		const h = await loadHarness({ command: "ok" });

		await h.run();

		expect(h.sendUserMessage).toHaveBeenCalledWith("Do work");
		expect(h.getActiveTools()).toEqual(["read"]);
		expect(h.getModel().id).toBe(OVERRIDE_MODEL.id);
		expect(h.getThinkingLevel()).toBe("high");

		h.settle();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(h.getActiveTools()).toEqual(["read", "edit", "write", "bash"]);
		expect(h.getModel().id).toBe(SESSION_MODEL.id);
		expect(h.getThinkingLevel()).toBe("medium");
	});
});
