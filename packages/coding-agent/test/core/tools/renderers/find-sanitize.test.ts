import { beforeAll, describe, expect, it } from "vitest";
import type { ToolRenderContext } from "../../../../src/core/extensions/types.ts";
import { findRenderers } from "../../../../src/core/tools/renderers/search/find.ts";
import { keyHint, keyText } from "../../../../src/modes/interactive/components/widgets/keybinding-hints.ts";
import { theme } from "../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme, type Theme } from "../../../../src/modes/interactive/theme/theme.ts";

const passthroughTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

function makeContext(args: Record<string, unknown>): ToolRenderContext {
	return {
		args,
		toolCallId: "find-sanitize-1",
		invalidate: () => {},
		lastComponent: undefined,
		state: {},
		cwd: "/tmp/project",
		executionStarted: false,
		argsComplete: true,
		isPartial: false,
		expanded: false,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		keyText,
		keyHint,
	};
}

describe("findRenderers.renderCall terminal sanitization (S01R0-018)", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("strips ANSI, OSC, DCS, C1, DEL and control characters from pattern and path", () => {
		const args = {
			pattern: "\x1b[2J\x1b[Hx\x1b]52;c;QQ==\x07\u009b31m*.ts\x7f",
			path: "/tmp/\x1b]0;pwn\x07\x1bPq#0\x1b\\\u009d0;bad\u009ccafé-\r\ndir",
		};
		const component = findRenderers.renderCall?.(args, passthroughTheme, makeContext(args));
		expect(component).toBeDefined();
		const rendered = component!.render(200).join("\n");

		expect(rendered).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
		expect(rendered).not.toContain("52;c;QQ==");
		expect(rendered).not.toContain("0;pwn");
		expect(rendered).not.toContain("q#0");
		expect(rendered).not.toContain("0;bad");
		expect(rendered).toContain("x*.ts");
		expect(rendered).toContain("/tmp/café-");
		expect(rendered).toContain("dir");
	});

	it("preserves theme SGR styling while keeping attacker control sequences out", () => {
		const args = {
			pattern: "日本語\x1b[2J*.md",
			path: "docs/\x1b]0;title\x07notes",
			limit: 10,
		};
		const component = findRenderers.renderCall?.(args, theme, makeContext(args));
		expect(component).toBeDefined();
		const rendered = component!.render(200).join("\n");

		// Theme SGR styling is still present
		expect(rendered).toMatch(/\x1b\[[0-9;]*m/);
		// Removing only SGR leaves zero control characters and zero attacker payloads
		const withoutSgr = rendered.replace(/\x1b\[[0-9;:]*m/g, "");
		expect(withoutSgr).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
		expect(withoutSgr).not.toContain("0;title");
		expect(withoutSgr).toContain("日本語*.md");
		expect(withoutSgr).toContain("docs/notes");
		expect(withoutSgr).toContain("(limit 10)");
	});
});
