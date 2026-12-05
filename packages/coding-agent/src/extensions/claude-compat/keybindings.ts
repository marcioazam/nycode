/**
 * claude-compat's shortcuts in the effective keybinding configuration, in memory only: keybindings.json is neither
 * created nor changed (migrations do not create it, #483) and no core default changes. Without this, on a fresh install
 * `ctrl+o` stays reserved to app.tools.expand and the transcript shortcut is ignored with a warning.
 */

import { getKeybindings, type KeybindingsConfig } from "@nycode/tui";
import { Compile } from "typebox/compile";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { KeybindingValueSchema } from "../../core/keybindings/key-id-schema.ts";
import { KeybindingsManager } from "../../core/keybindings/keybindings.ts";
import { addMissingClaudeKeybindings } from "./shortcuts.ts";

const isKeybindingValue = Compile(KeybindingValueSchema);

/** A no-op without the app's KeybindingsManager (print, RPC and ACP modes create none and register no shortcuts). */
export function applyClaudeKeybindings(): void {
	const keybindings = getKeybindings();
	if (!(keybindings instanceof KeybindingsManager)) return;
	const merged: KeybindingsConfig = {};
	for (const [id, value] of Object.entries(addMissingClaudeKeybindings(keybindings.getUserBindings()))) {
		if (isKeybindingValue.Check(value)) merged[id] = value;
	}
	keybindings.setUserBindings(merged);
}

/**
 * `keybindings.reload()` (/reload) returns to the file's keys, so /reload calls it before the session reload whose
 * session_start runs this merge again (modes/interactive/mode-actions/commands.ts).
 */
export function registerClaudeKeybindings(nycode: ExtensionAPI): void {
	nycode.on("session_start", () => applyClaudeKeybindings());
}
