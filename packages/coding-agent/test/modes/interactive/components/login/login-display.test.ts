import { setKeybindings, type TUI } from "@nycode/tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { LoginDialogComponent } from "../../../../../src/modes/interactive/components/login/login-dialog.ts";
import { OAuthSelectorComponent } from "../../../../../src/modes/interactive/components/login/oauth-selector.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

vi.mock("../../../../../src/clipboard/clipboard.ts", () => ({ copyToClipboard: vi.fn() }));
vi.mock("../../../../../src/browser/open-browser.ts", () => ({ openBrowser: vi.fn() }));

// Provider names, prompts and messages come from provider extensions and authorization servers: an OSC 52 sequence
// in one of them would write the terminal's clipboard.
const OSC52 = "\x1b]52;c;ZXZpbA==\x07";

describe("login display of provider text", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("drops terminal sequences from provider names and status sources in the selector", () => {
		const selector = new OAuthSelectorComponent(
			"login",
			[
				{
					id: "custom",
					name: `Custom${OSC52}`,
					authType: "api_key",
					status: { kind: "configured", type: "api_key", source: `vault${OSC52}` },
				},
			],
			() => {},
			() => {},
		);

		const out = selector.render(160).join("\n");

		expect(out).not.toContain("\x1b]52");
		expect(out).toContain("Custom");
		expect(out).toContain("vault");
	});

	it("drops terminal sequences from the title, info, links, progress, prompts and placeholders of the dialog", () => {
		const dialog = new LoginDialogComponent(
			{ requestRender: vi.fn() } as unknown as TUI,
			"custom",
			() => {},
			`Provider${OSC52}`,
		);
		dialog.showInfo(`Info${OSC52}`, [{ label: `Docs${OSC52}`, url: "https://example.com/docs" }]);
		dialog.showProgress(`Progress${OSC52}`);
		void dialog.showPrompt(`Prompt${OSC52}`, `sk-${OSC52}`);

		const out = dialog.render(160).join("\n");

		expect(out).not.toContain("\x1b]52");
		for (const word of ["Provider", "Info", "Docs", "Progress", "Prompt"]) expect(out).toContain(word);
	});
});
