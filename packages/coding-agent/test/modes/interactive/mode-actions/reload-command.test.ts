import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getKeybindings, setKeybindings } from "@nycode/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../../../../src/core/keybindings/keybindings.ts";
import { applyClaudeKeybindings } from "../../../../src/extensions/claude-compat/keybindings.ts";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { commandMethods } from "../../../../src/modes/interactive/mode-actions/commands.ts";

// U16-001: /reload re-reads keybindings.json first, then the session reload's session_start lets claude-compat merge
// its shortcuts in memory again. In the opposite order the merge is discarded and ctrl+o goes back to app.tools.expand.
describe("/reload keeps the claude-compat shortcuts", () => {
	const previousKeybindings = getKeybindings();
	let agentDir: string;

	beforeEach(() => {
		vi.stubEnv("NYCODE_AVISOS", "0");
		agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-reload-test-"));
	});

	afterEach(() => {
		setKeybindings(previousKeybindings);
		vi.unstubAllEnvs();
		fs.rmSync(agentDir, { recursive: true, force: true });
	});

	it("registers the in-memory claude-compat shortcuts after the keybindings reload, not before", async () => {
		const keybindings = KeybindingsManager.create(agentDir);
		setKeybindings(keybindings);
		applyClaudeKeybindings(); // session start
		expect(keybindings.getEffectiveConfig()["app.tools.expand"]).toBe("alt+o");

		const order: string[] = [];
		const reloadKeybindings = keybindings.reload.bind(keybindings);
		vi.spyOn(keybindings, "reload").mockImplementation(() => {
			order.push("keybindings.reload");
			reloadKeybindings();
		});
		const container = { clear: vi.fn(), addChild: vi.fn() };
		const mode = {
			keybindings,
			session: {
				isStreaming: false,
				isCompacting: false,
				reload: vi.fn(async (options?: { beforeSessionStart?: () => void }) => {
					order.push("session.reload");
					applyClaudeKeybindings(); // session_start of the reloaded session
					options?.beforeSessionStart?.();
				}),
				resourceLoader: { getThemes: () => ({ themes: [] }) },
				extensionRunner: {},
				modelRuntime: { getError: () => undefined },
			},
			settingsManager: { getHideThinkingBlock: () => false, getOutputPad: () => 0 },
			ui: { setFocus: vi.fn(), requestRender: vi.fn() },
			editorContainer: container,
			editor: {},
			builtInHeader: undefined,
			customHeader: undefined,
			toolOutputExpanded: false,
			themeController: { applyFromSettings: vi.fn() },
			resetExtensionUI: vi.fn(),
			rebuildChatFromMessages: vi.fn(),
			applyRuntimeSettings: vi.fn(),
			setupAutocompleteProvider: vi.fn(),
			setupExtensionShortcuts: vi.fn(),
			showLoadedResources: vi.fn(),
			maybeSaveImplicitProjectTrustAfterReload: () => false,
			showStatus: vi.fn(),
			showError: vi.fn(),
		};

		await commandMethods.handleReloadCommand.call(mode as unknown as InteractiveMode);

		expect(mode.showError).not.toHaveBeenCalled();
		expect(order).toEqual(["keybindings.reload", "session.reload"]);
		// Red with keybindings.reload() after session.reload: "ctrl+o" again.
		expect(keybindings.getEffectiveConfig()["app.tools.expand"]).toBe("alt+o");
	});
});
