import { describe, expect, it, vi } from "vitest";
import type { LoginDialogComponent } from "../../../../src/modes/interactive/components/login/login-dialog.ts";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { authMethods } from "../../../../src/modes/interactive/mode-actions/auth.ts";

describe("showAuthPrompt", () => {
	function fixture() {
		const dialog = { showPrompt: vi.fn(async () => "typed"), showManualInput: vi.fn(async () => "code") };
		const mode = { showAuthSelect: vi.fn() };
		const run = (prompt: Parameters<typeof authMethods.showAuthPrompt>[1]) =>
			authMethods.showAuthPrompt.call(
				mode as unknown as InteractiveMode,
				dialog as unknown as LoginDialogComponent,
				prompt,
				"provider",
			);
		return { dialog, run };
	}

	it("returns the typed answer when the login is not aborted", async () => {
		const { dialog, run } = fixture();
		await expect(run({ type: "text", message: "Name?", signal: new AbortController().signal })).resolves.toBe(
			"typed",
		);
		expect(dialog.showPrompt).toHaveBeenCalledOnce();
	});

	it("rejects an already aborted login without putting a prompt on screen", async () => {
		const { dialog, run } = fixture();
		// Red without the early check: showPrompt was called before the abort was noticed.
		await expect(run({ type: "secret", message: "Key?", signal: AbortSignal.abort() })).rejects.toThrow(
			"Login cancelled",
		);
		expect(dialog.showPrompt).not.toHaveBeenCalled();
		expect(dialog.showManualInput).not.toHaveBeenCalled();
	});
});
