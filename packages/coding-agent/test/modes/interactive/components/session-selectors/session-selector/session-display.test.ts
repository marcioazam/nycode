import { setKeybindings } from "@nycode/tui";
import { beforeAll, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../../src/core/keybindings/keybindings.ts";
import type { SessionInfo } from "../../../../../../src/core/session/session-manager.ts";
import { SessionSelectorHeader } from "../../../../../../src/modes/interactive/components/session-selectors/session-selector/session-header.ts";
import { SessionList } from "../../../../../../src/modes/interactive/components/session-selectors/session-selector/session-list.ts";
import { initTheme } from "../../../../../../src/modes/interactive/theme/theme.ts";

// An OSC 52 sequence writes the terminal's clipboard; a session file or an error message must not be able to send it.
const OSC52 = "\x1b]52;c;ZXZpbA==\x07";

function session(overrides: Partial<SessionInfo>): SessionInfo {
	return {
		path: "/tmp/display.jsonl",
		id: "s1",
		cwd: "/tmp/project",
		name: undefined,
		parentSessionPath: undefined,
		created: new Date(0),
		modified: new Date(0),
		messageCount: 1,
		firstMessage: "hello",
		allMessagesText: "hello",
		...overrides,
	};
}

describe("session selector display of untrusted text", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("drops terminal sequences and control characters from session names, cwd and path", () => {
		const list = new SessionList(
			[session({ name: `named${OSC52}\x9b31m`, cwd: `/tmp/a${OSC52}b`, path: `/tmp/p${OSC52}.jsonl` })],
			true,
			"recent",
			"all",
			new KeybindingsManager(),
		);
		list.handleInput("\x10"); // ctrl+p: show the path too
		const out = list.render(200).join("\n");
		expect(out).not.toContain("\x1b]52");
		expect(out).not.toContain("\x9b");
		expect(out).toContain("named");
	});

	it("drops terminal sequences from the status message", () => {
		const header = new SessionSelectorHeader("current", "recent", "all", () => {});
		header.setStatusMessage({ type: "error", message: `Failed to delete: trash: ${OSC52}denied` });
		const out = header.render(200).join("\n");
		expect(out).not.toContain("\x1b]52");
		expect(out).toContain("denied");
	});
});
