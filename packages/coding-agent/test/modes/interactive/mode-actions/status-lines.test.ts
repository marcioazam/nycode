import { Container } from "@nycode/tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { eventMethods } from "../../../../src/modes/interactive/mode-actions/events.ts";
import { lifecycleMethods } from "../../../../src/modes/interactive/mode-actions/lifecycle.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

// Text from providers, extensions and the file system reaches these rows: an OSC 52 clipboard write must not survive.
const OSC_52 = "\u001b]52;c;ZXZpbA==\u0007";

describe("status, warning and error rows", () => {
	beforeEach(() => {
		vi.stubEnv("NYCODE_AVISOS", "0");
		initTheme("dark");
	});

	function host() {
		return {
			chatContainer: new Container(),
			outputPad: 1,
			ui: { requestRender: vi.fn() },
			lastStatusText: undefined,
			lastStatusSpacer: undefined,
			lastStatusMessage: "",
			managedToolStatusStarted: false,
			showTrustedStatus: eventMethods.showTrustedStatus,
		};
	}

	it("showError removes terminal escape sequences and keeps the Error prefix", () => {
		const mode = host();
		lifecycleMethods.showError.call(mode as unknown as InteractiveMode, `boom${OSC_52}!`);
		const output = mode.chatContainer.render(80).join("\n");
		expect(output).not.toContain("]52");
		expect(output).toContain("Error: boom!");
	});

	it("showWarning removes terminal escape sequences", () => {
		const mode = host();
		lifecycleMethods.showWarning.call(mode as unknown as InteractiveMode, `careful${OSC_52}`);
		const output = mode.chatContainer.render(80).join("\n");
		expect(output).not.toContain("]52");
		expect(output).toContain("Warning: careful");
	});

	it("showStatus removes terminal escape sequences, also when it updates the previous status line", () => {
		const mode = host();
		eventMethods.showStatus.call(mode as unknown as InteractiveMode, "first");
		eventMethods.showStatus.call(mode as unknown as InteractiveMode, `second${OSC_52}`);
		const output = mode.chatContainer.render(80).join("\n");
		expect(output).not.toContain("]52");
		expect(output).toContain("second");
		expect(output).not.toContain("first");
	});

	it("showManagedToolStatus removes terminal escape sequences", () => {
		const mode = host();
		eventMethods.showManagedToolStatus.call(mode as unknown as InteractiveMode, {
			type: "warning",
			message: `tool${OSC_52}`,
		});
		const output = mode.chatContainer.render(80).join("\n");
		expect(output).not.toContain("]52");
		expect(output).toContain("Warning: tool");
	});
});
