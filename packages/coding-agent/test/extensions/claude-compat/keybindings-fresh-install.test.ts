// Regression test for s06-001: fresh installs without keybindings.json must not emit
// ctrl+o / ctrl+e shortcut conflict warnings, and the claude-compat ctrl+o transcript
// shortcut must register cleanly while preserving user overrides when keybindings.json exists.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getKeybindings, setKeybindings } from "@nycode/tui";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import { KeybindingsManager } from "../../../src/core/keybindings/keybindings.ts";
import claudeCompatExtension from "../../../src/extensions/claude-compat/index.ts";
import { addMissingClaudeKeybindings, mergeKeybindings } from "../../../src/extensions/claude-compat/shortcuts.ts";
import diagnosticsExtension from "../../../src/extensions/diagnostics/index.ts";
import { runMigrations } from "../../../src/migrations.ts";
import { createHarness, createTestUiContext, type Harness } from "../../suite/harness.ts";

describe("fresh install keybindings migration and builtin shortcuts (s06-001)", () => {
	const tempDirs: string[] = [];
	const harnesses: Harness[] = [];
	const previousAgentDir = process.env[ENV_AGENT_DIR];
	const previousKeybindings = getKeybindings();

	afterEach(() => {
		setKeybindings(previousKeybindings);
		if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previousAgentDir;
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	function createEmptyAgentDir(): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-fresh-home-"));
		tempDirs.push(dir);
		return dir;
	}

	// Boots the app's KeybindingsManager (global, as interactive mode does) and a session with claude-compat + diagnostics.
	async function startFreshSession(agentDir: string) {
		process.env[ENV_AGENT_DIR] = agentDir;
		runMigrations(agentDir);
		const keybindings = KeybindingsManager.create(agentDir);
		setKeybindings(keybindings);
		const harness = await createHarness({ extensionFactories: [claudeCompatExtension, diagnosticsExtension] });
		harnesses.push(harness);
		const notifications: string[] = [];
		await harness.session.bindExtensions({
			uiContext: createTestUiContext({ notify: (msg) => notifications.push(msg) }),
		});
		const runner = harness.session.extensionRunner;
		expect(runner).toBeDefined();
		if (!runner) throw new Error("expected extensionRunner");
		return { keybindings, runner, notifications };
	}

	// U16-001: the claude-compat shortcuts were inactive on a fresh install (no keybindings.json, no production caller).
	it("fresh install without keybindings.json: claude-compat merges its shortcuts in memory, ctrl+o and ctrl+e register with zero warnings", async () => {
		const agentDir = createEmptyAgentDir();
		const keybindingsPath = path.join(agentDir, "keybindings.json");
		expect(fs.existsSync(keybindingsPath)).toBe(false);

		const { keybindings, runner, notifications } = await startFreshSession(agentDir);

		// Never written, and no core default changed.
		expect(fs.existsSync(keybindingsPath)).toBe(false);
		expect(KeybindingsManager.create(agentDir).getEffectiveConfig()["app.tools.expand"]).toBe("ctrl+o");

		const effective = keybindings.getEffectiveConfig();
		expect(effective["app.tools.expand"]).toBe("alt+o"); // red without the fix: "ctrl+o"
		expect(effective["app.tree.filter.cycleForward"]).toBe("alt+shift+o");
		expect(keybindings.getKeys("tui.editor.cursorLineEnd")).toEqual(["end"]);

		const shortcuts = runner.getShortcuts(effective);
		expect(runner.getShortcutDiagnostics()).toEqual([]); // red without the fix: ctrl+o reserved + ctrl+e conflict warnings
		expect(shortcuts.has("ctrl+o")).toBe(true);
		expect(shortcuts.has("ctrl+e")).toBe(true);

		const ctrlO = shortcuts.get("ctrl+o");
		expect(ctrlO).toBeDefined();
		await ctrlO?.handler(runner.createContext());
		expect(notifications).toContain("A conversa ainda está vazia.");
	});

	it("in-memory merge keeps what the user set in keybindings.json and leaves the file untouched", async () => {
		const agentDir = createEmptyAgentDir();
		const keybindingsPath = path.join(agentDir, "keybindings.json");
		const userFile = `${JSON.stringify({ "app.model.select": "ctrl+k", "app.tools.expand": "ctrl+x" }, null, 2)}\n`;
		fs.writeFileSync(keybindingsPath, userFile, "utf-8");

		const { keybindings } = await startFreshSession(agentDir);

		const effective = keybindings.getEffectiveConfig();
		expect(effective["app.model.select"]).toBe("ctrl+k"); // user wins over the claude-compat alt+p
		expect(effective["app.tools.expand"]).toBe("ctrl+x");
		expect(effective["app.tree.filter.cycleForward"]).toBe("alt+shift+o"); // missing id merged
		expect(fs.readFileSync(keybindingsPath, "utf-8")).toBe(userFile);
	});

	it("addMissingClaudeKeybindings only adds absent ids, swaps stale nycode defaults and is idempotent", () => {
		const fresh = addMissingClaudeKeybindings({});
		expect(fresh).toEqual(mergeKeybindings({}));
		expect(addMissingClaudeKeybindings(fresh)).toEqual(fresh);

		const user = {
			"app.model.select": "ctrl+k",
			"app.exit": "ctrl+q",
			"app.tools.expand": "ctrl+o",
			"tui.editor.cursorLineEnd": ["ctrl+shift+e"],
		};
		const merged = addMissingClaudeKeybindings(user);
		expect(merged["app.model.select"]).toBe("ctrl+k");
		expect(merged["app.exit"]).toBe("ctrl+q");
		expect(merged["app.tools.expand"]).toBe("alt+o"); // stale nycode default replaced
		expect(merged["tui.editor.cursorLineEnd"]).toEqual(["ctrl+shift+e"]); // custom kept
		expect(merged["app.thinking.toggle"]).toBe("alt+t");
		expect(addMissingClaudeKeybindings(merged)).toEqual(merged);
	});

	it("a keybindings.json already written by mergeKeybindings: ctrl+o and ctrl+e still register with zero conflict warnings", async () => {
		const agentDir = createEmptyAgentDir();
		const keybindingsPath = path.join(agentDir, "keybindings.json");
		expect(fs.existsSync(keybindingsPath)).toBe(false);

		process.env[ENV_AGENT_DIR] = agentDir;
		runMigrations(agentDir);

		// The migration never creates the file; the claude-compat command writes it (simulated here).
		expect(fs.existsSync(keybindingsPath)).toBe(false);
		fs.writeFileSync(keybindingsPath, `${JSON.stringify(mergeKeybindings({}), null, 2)}\n`, "utf-8");
		const saved = JSON.parse(fs.readFileSync(keybindingsPath, "utf-8")) as Record<string, unknown>;
		expect(saved["app.tools.expand"]).toBe("alt+o");
		expect(saved["app.tree.filter.cycleForward"]).toBe("alt+shift+o");
		expect(saved["tui.editor.cursorLineEnd"]).toEqual(["end"]);

		const keybindings = KeybindingsManager.create(agentDir);
		const effective = keybindings.getEffectiveConfig();
		expect(effective["app.tools.expand"]).toBe("alt+o");
		expect(effective["app.tree.filter.cycleForward"]).toBe("alt+shift+o");
		expect(keybindings.getKeys("tui.editor.cursorLineEnd")).toEqual(["end"]);

		const harness = await createHarness({
			extensionFactories: [claudeCompatExtension, diagnosticsExtension],
		});
		harnesses.push(harness);
		const notifications: string[] = [];
		await harness.session.bindExtensions({
			uiContext: createTestUiContext({
				notify: (msg) => notifications.push(msg),
			}),
		});

		const runner = harness.session.extensionRunner;
		expect(runner).toBeDefined();
		if (!runner) throw new Error("expected extensionRunner");
		const shortcuts = runner.getShortcuts(effective);
		expect(runner.getShortcutDiagnostics()).toEqual([]);
		expect(shortcuts.has("ctrl+o")).toBe(true);
		expect(shortcuts.has("ctrl+e")).toBe(true);

		// Invoking the registered ctrl+o shortcut reaches the transcript handler (empty conversation notice).
		const ctrlO = shortcuts.get("ctrl+o");
		expect(ctrlO).toBeDefined();
		await ctrlO?.handler(runner.createContext());
		expect(notifications).toContain("A conversa ainda está vazia.");
	});

	it("preserves existing user overrides in keybindings.json without overwriting them", () => {
		const agentDir = createEmptyAgentDir();
		const keybindingsPath = path.join(agentDir, "keybindings.json");
		const userConfig = {
			"app.tools.expand": "ctrl+x",
			"tui.editor.cursorLineEnd": ["end", "ctrl+shift+e"],
		};
		fs.writeFileSync(keybindingsPath, `${JSON.stringify(userConfig, null, 2)}\n`, "utf-8");

		process.env[ENV_AGENT_DIR] = agentDir;
		runMigrations(agentDir);

		const saved = JSON.parse(fs.readFileSync(keybindingsPath, "utf-8")) as Record<string, unknown>;
		expect(saved).toEqual(userConfig);

		const keybindings = KeybindingsManager.create(agentDir);
		expect(keybindings.getEffectiveConfig()["app.tools.expand"]).toBe("ctrl+x");
		expect(keybindings.getEffectiveConfig()["tui.editor.cursorLineEnd"]).toEqual(["end", "ctrl+shift+e"]);
	});

	it("mergeKeybindings keeps custom user overrides for app.tools.expand and tui.editor.cursorLineEnd", () => {
		const fresh = mergeKeybindings({});
		expect(fresh["app.tools.expand"]).toBe("alt+o");
		expect(fresh["app.tree.filter.cycleForward"]).toBe("alt+shift+o");
		expect(fresh["tui.editor.cursorLineEnd"]).toEqual(["end"]);

		const custom = mergeKeybindings({
			"app.tools.expand": "ctrl+x",
			"tui.editor.cursorLineEnd": ["ctrl+shift+e"],
			"app.exit": "ctrl+q",
		});
		expect(custom["app.tools.expand"]).toBe("ctrl+x");
		expect(custom["tui.editor.cursorLineEnd"]).toEqual(["ctrl+shift+e"]);
		expect(custom["app.exit"]).toBe("ctrl+q");

		const defaultsReplaced = mergeKeybindings({
			"app.tools.expand": "ctrl+o",
			"tui.editor.cursorLineEnd": ["end", "ctrl+e"],
		});
		expect(defaultsReplaced["app.tools.expand"]).toBe("alt+o");
		expect(defaultsReplaced["tui.editor.cursorLineEnd"]).toEqual(["end"]);
	});
});
