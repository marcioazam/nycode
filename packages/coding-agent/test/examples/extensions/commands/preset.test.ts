import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Component, TUI } from "@nycode/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import presetExtension from "../../../../examples/extensions/commands/preset.ts";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	RegisteredCommand,
} from "../../../../src/core/extensions/types.ts";
import { theme } from "../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme, type Theme } from "../../../../src/modes/interactive/theme/theme.ts";

const SGR_RE = /\x1b\[[0-9;:]*m/g;
const CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

type EventHandler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
type ShortcutHandler = (ctx: ExtensionContext) => Promise<void>;

function createPresetHarness(options: {
	cwd: string;
	agentDir: string;
	initialTools?: string[];
	allTools?: string[];
	presetFlag?: string;
	sessionEntries?: Array<{ type: string; customType?: string; data?: unknown }>;
	setModelResult?: boolean;
}) {
	const handlers = new Map<string, EventHandler>();
	const commands = new Map<string, Omit<RegisteredCommand, "name">>();
	let shortcutHandler: ShortcutHandler | undefined;

	let activeTools = [...(options.initialTools ?? ["read", "bash", "edit", "write", "grep", "find", "ls"])];
	const allToolNames = options.allTools ?? ["read", "bash", "edit", "write", "grep", "find", "ls"];
	let thinkingLevel = "medium";

	const setActiveTools = vi.fn((tools: string[]) => {
		activeTools = [...tools];
	});
	const setModel = vi.fn(async () => options.setModelResult ?? true);
	const setThinkingLevel = vi.fn((level: string) => {
		thinkingLevel = level;
	});
	const notify = vi.fn();
	const setStatus = vi.fn();
	const appendEntry = vi.fn();

	const api = {
		registerFlag() {},
		getFlag(name: string) {
			return name === "preset" ? options.presetFlag : undefined;
		},
		getThinkingLevel: () => thinkingLevel,
		setThinkingLevel,
		getActiveTools: () => [...activeTools],
		getAllTools: () => allToolNames.map((name) => ({ name })),
		setActiveTools,
		setModel,
		registerShortcut(_key: unknown, opts: { handler: ShortcutHandler }) {
			shortcutHandler = opts.handler;
		},
		registerCommand(name: string, opts: Omit<RegisteredCommand, "name">) {
			commands.set(name, opts);
		},
		on(event: string, handler: EventHandler) {
			handlers.set(event, handler);
		},
		appendEntry,
	} as unknown as ExtensionAPI;

	presetExtension(api);

	let customSelectResult: string | null = null;
	const renderedOverlays: string[] = [];

	const ctx = {
		cwd: options.cwd,
		model: { provider: "anthropic", id: "claude-sonnet-4-5" },
		modelRegistry: {
			find: (provider: string, model: string) => (provider === "known" ? { provider, id: model } : undefined),
		},
		sessionManager: {
			getEntries: () => options.sessionEntries ?? [],
		},
		ui: {
			notify,
			setStatus,
			theme: {
				fg: (_color: string, text: string) => text,
				bold: (text: string) => text,
			},
			async custom<T>(factory: (tui: TUI, th: Theme, kb: unknown, done: (val: T) => void) => Component) {
				const comp = factory({ requestRender() {} } as unknown as TUI, theme, {}, () => {});
				renderedOverlays.push(comp.render(120).join("\n"));
				return customSelectResult as unknown as T;
			},
		},
	} as unknown as ExtensionCommandContext;

	return {
		handlers,
		commands,
		ctx,
		notify,
		setStatus,
		setActiveTools,
		setModel,
		setThinkingLevel,
		renderedOverlays,
		setCustomSelectResult(val: string | null) {
			customSelectResult = val;
		},
		getShortcutHandler: () => shortcutHandler!,
		getActiveTools: () => activeTools,
	};
}

describe("examples/extensions/preset Wave L3-A fixes", () => {
	let tmpRoot: string;
	let projectDir: string;
	let agentDir: string;
	let savedAgentDir: string | undefined;

	beforeEach(() => {
		initTheme("dark");
		tmpRoot = mkdtempSync(join(tmpdir(), "nycode-preset-test-"));
		projectDir = join(tmpRoot, "project");
		agentDir = join(tmpRoot, "agent");
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	});

	afterEach(() => {
		if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	describe("S02F-PRESET-INJ: sanitize untrusted preset fields before terminal rendering", () => {
		it("strips OSC/CSI/DCS/C1 control sequences in notify, status, and SelectList output", async () => {
			const evilName = "evil\x1b]52;c;QQ==\x07\x1b[2J";
			writeFileSync(
				join(projectDir, ".nycode", "presets.json"),
				JSON.stringify({
					[evilName]: {
						provider: "prov\x1b]0;pwn\x07",
						model: "mod\x1bPq#0\x1b\\",
						tools: ["read", "badtool\u009b31m"],
						instructions: "Guide\x1b]52;c;INST\x07 line",
					},
				}),
			);

			const h = createPresetHarness({
				cwd: projectDir,
				agentDir,
				presetFlag: evilName,
			});

			await h.handlers.get("session_start")!({}, h.ctx);

			// All notifications and status updates must be free of control sequences and injected payloads.
			expect(h.notify.mock.calls.length).toBeGreaterThan(0);
			for (const [message] of h.notify.mock.calls) {
				const str = String(message);
				expect(str).not.toMatch(CONTROL_RE);
				expect(str).not.toContain("52;c;QQ==");
				expect(str).not.toContain("0;pwn");
				expect(str).not.toContain("q#0");
			}
			const joinedNotifies = h.notify.mock.calls.map(([m]) => String(m)).join("\n");
			expect(joinedNotifies).toContain("evil");
			expect(joinedNotifies).toContain("prov/mod");
			expect(joinedNotifies).toContain("badtool");

			for (const [, statusValue] of h.setStatus.mock.calls) {
				if (statusValue !== undefined) {
					const str = String(statusValue);
					expect(str).not.toMatch(CONTROL_RE);
					expect(str).not.toContain("52;c;QQ==");
					expect(str).toContain("preset:evil");
				}
			}

			// Opening the selector must sanitize labels and descriptions inside SelectList.
			h.setCustomSelectResult(null);
			await h.commands.get("preset")!.handler("", h.ctx);
			expect(h.renderedOverlays.length).toBe(1);
			const overlayPlain = h.renderedOverlays[0]!.replace(SGR_RE, "");
			expect(overlayPlain).not.toMatch(CONTROL_RE);
			expect(overlayPlain).not.toContain("52;c;QQ==");
			expect(overlayPlain).not.toContain("52;c;INST");
			expect(overlayPlain).not.toContain("0;pwn");
			expect(overlayPlain).not.toContain("q#0");
			expect(overlayPlain).toContain("evil (active)");
			expect(overlayPlain).toContain("prov/mod");
		});
	});

	describe("S02R0-012: clearing a session-restored preset preserves existing active tools", () => {
		it("does not overwrite active tools with hardcoded 4-tool list when clearing a restored preset", async () => {
			writeFileSync(
				join(projectDir, ".nycode", "presets.json"),
				JSON.stringify({
					plan: { tools: ["read", "grep"], instructions: "Plan only" },
				}),
			);

			const initialTools = ["read", "bash", "edit", "write", "grep", "find", "ls"];
			const h = createPresetHarness({
				cwd: projectDir,
				agentDir,
				initialTools,
				sessionEntries: [{ type: "custom", customType: "preset-state", data: { name: "plan" } }],
			});

			await h.handlers.get("session_start")!({}, h.ctx);
			expect(h.setActiveTools).not.toHaveBeenCalled();

			// Clear via /preset -> (none)
			h.setCustomSelectResult("(none)");
			await h.commands.get("preset")!.handler("", h.ctx);

			expect(h.setActiveTools).not.toHaveBeenCalled();
			expect(h.getActiveTools()).toEqual(initialTools);
		});

		it("preserves active tools when clearing a restored preset via cycle shortcut", async () => {
			writeFileSync(
				join(projectDir, ".nycode", "presets.json"),
				JSON.stringify({
					plan: { tools: ["read", "grep"], instructions: "Plan only" },
				}),
			);

			const initialTools = ["read", "bash", "edit", "write", "grep", "find", "ls"];
			const h = createPresetHarness({
				cwd: projectDir,
				agentDir,
				initialTools,
				sessionEntries: [{ type: "custom", customType: "preset-state", data: { name: "plan" } }],
			});

			await h.handlers.get("session_start")!({}, h.ctx);
			await h.getShortcutHandler()(h.ctx);

			expect(h.setActiveTools).not.toHaveBeenCalled();
			expect(h.getActiveTools()).toEqual(initialTools);
		});

		it("restores snapshotted tools when clearing a preset that was applied in this session", async () => {
			writeFileSync(
				join(projectDir, ".nycode", "presets.json"),
				JSON.stringify({
					plan: { tools: ["read", "grep"], instructions: "Plan only" },
				}),
			);

			const initialTools = ["read", "bash", "edit", "write", "grep", "find", "ls"];
			const h = createPresetHarness({ cwd: projectDir, agentDir, initialTools });

			await h.handlers.get("session_start")!({}, h.ctx);
			await h.commands.get("preset")!.handler("plan", h.ctx);
			expect(h.getActiveTools()).toEqual(["read", "grep"]);

			h.setCustomSelectResult("(none)");
			await h.commands.get("preset")!.handler("", h.ctx);
			expect(h.getActiveTools()).toEqual(initialTools);
		});
	});

	describe("S02R0-013: malformed presets.json reports config validation errors instead of crashing", () => {
		it("reports config error without throwing when preset.tools is a string or fields have wrong types", async () => {
			writeFileSync(
				join(projectDir, ".nycode", "presets.json"),
				JSON.stringify({
					brokenTools: { tools: "read,bash" },
					brokenInstructions: { instructions: 123 },
					brokenThinking: { thinkingLevel: "galaxy" },
					good: { tools: ["read", "grep"], instructions: "Be concise" },
				}),
			);

			const h = createPresetHarness({ cwd: projectDir, agentDir });
			await h.handlers.get("session_start")!({}, h.ctx);

			// Applying the malformed preset must not throw TypeError and must notify a config error.
			h.notify.mockClear();
			await expect(h.commands.get("preset")!.handler("brokenTools", h.ctx)).resolves.toBeUndefined();
			expect(h.setActiveTools).not.toHaveBeenCalled();
			expect(h.notify).toHaveBeenCalledWith(
				expect.stringMatching(/brokenTools.*presets\.json|presets\.json.*brokenTools/i),
				"error",
			);

			h.notify.mockClear();
			await expect(h.commands.get("preset")!.handler("brokenInstructions", h.ctx)).resolves.toBeUndefined();
			expect(h.notify).toHaveBeenCalledWith(expect.stringMatching(/brokenInstructions/i), "error");

			h.notify.mockClear();
			await expect(h.commands.get("preset")!.handler("brokenThinking", h.ctx)).resolves.toBeUndefined();
			expect(h.notify).toHaveBeenCalledWith(expect.stringMatching(/brokenThinking/i), "error");

			// Valid sibling presets still load and work.
			await h.commands.get("preset")!.handler("good", h.ctx);
			expect(h.getActiveTools()).toEqual(["read", "grep"]);
		});
	});
});
