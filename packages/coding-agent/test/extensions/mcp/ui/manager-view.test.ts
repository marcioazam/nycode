import { setKeybindings, type TUI } from "@nycode/tui";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { KeybindingsManager } from "../../../../src/core/keybindings/keybindings.ts";
import { McpManagerView } from "../../../../src/extensions/mcp/ui.ts";
import { theme } from "../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../src/text/ansi.ts";

const ESCAPE = "\x1b";
const tui = { requestRender: vi.fn() } as unknown as TUI;

function rendered(view: McpManagerView): string {
	return stripAnsi(view.render(80).join("\n"));
}

describe("MCP manager status screen", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	// #10565
	test("cancels the running operation with the cancel key", () => {
		const view = new McpManagerView(tui, theme, new KeybindingsManager());
		const onCancel = vi.fn();
		view.status("Sign in to issues", "Contacting the authorization server…", onCancel);
		expect(rendered(view)).toContain("cancel");
		view.handleInput(ESCAPE);
		expect(onCancel).toHaveBeenCalledOnce();
	});

	test("ignores the cancel key for operations that cannot be cancelled", () => {
		const view = new McpManagerView(tui, theme, new KeybindingsManager());
		view.status("Sign in to issues", "Connecting…");
		expect(rendered(view)).not.toContain("cancel");
		view.handleInput(ESCAPE);
	});
});

describe("MCP manager menu", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	// #7629
	test("captures fullscreen viewport keys only while a menu list is shown", async () => {
		const view = new McpManagerView(tui, theme, new KeybindingsManager());
		const items = Array.from({ length: 20 }, (_, index) => ({ value: `server-${index}`, label: `server-${index}` }));
		const result = view.menu(() => ({ title: "MCP servers", items, confirmLabel: "open", cancelLabel: "close" }));
		expect(view.capturesViewportInput).toBe(true);

		view.handleInput("\x1b[6~"); // PageDown
		view.handleInput("\r");
		await expect(result).resolves.toBe("server-12");

		view.status("Sign in to issues", "Connecting…");
		expect(view.capturesViewportInput).toBe(false);
	});

	test("S02R2-10: sanitizes ESC/CSI/OSC/DCS/C1 in menu titles, details, errors, item labels/descriptions, and status", () => {
		const HAS_CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
		const stripSgrOnly = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
		const osc = "\x1b]52;c;AA==\x07";
		const csi = "\x1b[2J\x1b[45;5m";
		const dcs = "\x1bP+q544e\x1b\\";
		const c1 = "\u009b31m\u009d0;pwn\u009c";

		const view = new McpManagerView(tui, theme, new KeybindingsManager());
		void view.menu(() => ({
			title: `Tools of srv${osc}1`,
			details: `Exposure: ${csi}direct`,
			error: `conn ${dcs}failed${c1}`,
			items: [
				{
					value: `tool${osc}1`,
					label: `tool${osc}1`,
					description: `desc ${osc}safe${csi}${dcs}${c1}`,
				},
				{
					value: `${osc}`,
					label: `${osc}`,
					description: `only-osc ${csi}ok`,
				},
			],
			confirmLabel: `open${osc}`,
			cancelLabel: `back${csi}`,
		}));

		const menuRaw = view.render(120).join("\n");
		expect(menuRaw).not.toContain("\x1b[45;5m");
		const menuNoSgr = stripSgrOnly(menuRaw);
		expect(HAS_CTRL.test(menuNoSgr), `menu leaked control chars: ${JSON.stringify(menuNoSgr)}`).toBe(false);
		expect(menuNoSgr).toContain("Tools of srv1");
		expect(menuNoSgr).toContain("Exposure: direct");
		expect(menuNoSgr).toContain("conn failed");
		expect(menuNoSgr).toContain("tool1");
		expect(menuNoSgr).toContain("desc safe");

		view.status(`Sign in ${osc}srv`, `Wait ${csi}${dcs}${c1}now`);
		const statusRaw = view.render(120).join("\n");
		expect(statusRaw).not.toContain("\x1b[45;5m");
		const statusNoSgr = stripSgrOnly(statusRaw);
		expect(HAS_CTRL.test(statusNoSgr), `status leaked control chars: ${JSON.stringify(statusNoSgr)}`).toBe(false);
		expect(statusNoSgr).toContain("Sign in srv");
		expect(statusNoSgr).toContain("Wait now");
	});
});
