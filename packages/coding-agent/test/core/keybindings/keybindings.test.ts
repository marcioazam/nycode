import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createDefaultKeybindings,
	KEYBINDINGS,
	KeybindingsManager,
	migrateKeybindingsConfig,
	useWindowsKeybindings,
} from "../../../src/core/keybindings/keybindings.ts";

// WSL detection itself is covered by wsl.test.ts; here it is stubbed so the results do not depend on the host.
const mocks = vi.hoisted(() => ({ isWSL: vi.fn<(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv) => boolean>() }));
vi.mock("../../../src/clipboard/wsl.ts", () => ({ isWSL: mocks.isWSL }));

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// U01-SET-007: the legacy-name check used `in`, so an inherited name (`constructor`, `toString`) was "migrated" to
// the inherited function, and a `__proto__` key set the prototype of the migrated config.
describe("migrateKeybindingsConfig with prototype-named keys", () => {
	it("keeps a key named like an Object.prototype member as it is", () => {
		const { config, migrated } = migrateKeybindingsConfig({ constructor: "ctrl+x", toString: "ctrl+y" });

		expect(migrated).toBe(false);
		expect(Object.keys(config).sort()).toEqual(["constructor", "toString"]);
		expect(config.constructor).toBe("ctrl+x");
	});

	it("keeps a __proto__ key an own key instead of setting the prototype", () => {
		const raw: Record<string, unknown> = JSON.parse('{"__proto__": {"app.interrupt": "ctrl+c"}}');
		const { config } = migrateKeybindingsConfig(raw);

		expect(Object.getPrototypeOf(config)).toBe(Object.prototype);
		expect(Object.hasOwn(config, "__proto__")).toBe(true);
	});
});

describe("KeybindingsManager file loading and validation", () => {
	// U01-SET-035: a JSON array passed typeof === "object" && !== null and bound index "0" as a keybinding.
	it("ignores a keybindings.json file containing a JSON array", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keybindings-array-"));
		tempDirs.push(dir);
		fs.writeFileSync(path.join(dir, "keybindings.json"), JSON.stringify(["ctrl+a"]));

		const manager = KeybindingsManager.create(dir);
		expect(manager.getUserBindings()).toEqual({});
	});

	it("validates user keybinding overrides and drops malformed values", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keybindings-valid-"));
		tempDirs.push(dir);
		fs.writeFileSync(
			path.join(dir, "keybindings.json"),
			JSON.stringify({
				"app.interrupt": "ctrl+x",
				"app.clear": 123,
				"app.exit": ["not-a-valid-key-id"],
			}),
		);

		const manager = KeybindingsManager.create(dir);
		expect(manager.getUserBindings()).toEqual({ "app.interrupt": "ctrl+x" });
		expect(manager.getEffectiveConfig()["app.interrupt"]).toBe("ctrl+x");
		expect(manager.getEffectiveConfig()["app.clear"]).toBe("ctrl+c");
		expect(manager.getEffectiveConfig()["app.exit"]).toBe("ctrl+d");
	});
});

describe("Windows keybinding defaults", () => {
	beforeEach(() => {
		mocks.isWSL.mockReset();
		mocks.isWSL.mockReturnValue(false);
	});

	it("uses Windows keybindings on native Windows", () => {
		expect(useWindowsKeybindings("win32", {})).toBe(true);
	});

	it("uses Windows keybindings in WSL, detected by the shared WSL check", () => {
		mocks.isWSL.mockReturnValue(true);
		const env = { WSL_DISTRO_NAME: "Ubuntu" };
		expect(useWindowsKeybindings("linux", env)).toBe(true);
		expect(mocks.isWSL).toHaveBeenCalledWith("linux", env);
	});

	it("does not use Windows keybindings from WT_SESSION alone", () => {
		expect(useWindowsKeybindings("linux", { WT_SESSION: "session" })).toBe(false);
	});

	it("keeps non-Windows defaults on other platforms", () => {
		expect(useWindowsKeybindings("linux", {})).toBe(false);
		expect(useWindowsKeybindings("darwin", {})).toBe(false);
	});

	// U01-SET-012: computed directly without dynamic import().
	it("keeps ctrl+v as a paste key on WSL", () => {
		mocks.isWSL.mockReturnValue(true);
		const wslKeybindings = createDefaultKeybindings("linux", { WSL_DISTRO_NAME: "Ubuntu" });
		expect(wslKeybindings["app.clipboard.pasteImage"].defaultKeys).toEqual(["alt+v", "ctrl+v"]);
	});

	it("applies the detected defaults consistently", () => {
		const windowsKeybindings = useWindowsKeybindings();
		const nativeWindows = process.platform === "win32";

		expect(KEYBINDINGS["app.clipboard.pasteImage"].defaultKeys).toEqual(
			windowsKeybindings ? ["alt+v", "ctrl+v"] : "ctrl+v",
		);
		expect(KEYBINDINGS["tui.altScreen.search"].defaultKeys).toBe(windowsKeybindings ? "ctrl+f" : "ctrl+shift+f");
		expect(KEYBINDINGS["app.message.followUp"].defaultKeys).toBe(windowsKeybindings ? "ctrl+q" : "alt+enter");
		expect(KEYBINDINGS["app.model.cycleBackward"].defaultKeys).toBe(windowsKeybindings ? "alt+p" : "shift+ctrl+p");
		expect(KEYBINDINGS["tui.editor.undo"].defaultKeys).toBe(
			nativeWindows ? "ctrl+z" : windowsKeybindings ? "alt+z" : "ctrl+-",
		);
		expect(KEYBINDINGS["tui.altScreen.previousPrompt"].defaultKeys).toEqual(
			windowsKeybindings ? "ctrl+up" : ["ctrl+shift+up", "ctrl+up"],
		);
		expect(KEYBINDINGS["tui.altScreen.nextPrompt"].defaultKeys).toEqual(
			windowsKeybindings ? "ctrl+down" : ["ctrl+shift+down", "ctrl+down"],
		);
		expect(KEYBINDINGS["app.message.dequeue"].defaultKeys).toBe(windowsKeybindings ? "alt+q" : "alt+up");
	});
});
