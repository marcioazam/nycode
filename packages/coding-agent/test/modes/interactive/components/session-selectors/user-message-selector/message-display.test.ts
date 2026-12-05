import { beforeAll, describe, expect, it } from "vitest";
import { UserMessageSelectorComponent } from "../../../../../../src/modes/interactive/components/session-selectors/user-message-selector.ts";
import { initTheme } from "../../../../../../src/modes/interactive/theme/theme.ts";

describe("UserMessageSelectorComponent message display", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	// A pasted terminal output keeps its escape sequences in the message; /fork must not send them to the terminal.
	it("drops terminal sequences and control characters from message text", () => {
		const selector = new UserMessageSelectorComponent(
			[{ id: "m1", text: "fix this\n\x1b]52;c;ZXZpbA==\x07\x1b[2Joutput" }],
			() => {},
			() => {},
		);

		const out = selector.render(160).join("\n");

		expect(out).not.toContain("\x1b]52");
		expect(out).not.toContain("\x1b[2J");
		expect(out).toContain("fix this");
		expect(out).toContain("output");
	});
});
