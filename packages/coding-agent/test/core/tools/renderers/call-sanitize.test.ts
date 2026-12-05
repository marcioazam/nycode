// S01R0-018 fixed the find header only; the other built-in call headers took the same model-controlled text raw.
import { getCapabilities, resetCapabilitiesCache, setCapabilities } from "@nycode/tui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolRenderContext, ToolRenderers } from "../../../../src/core/extensions/types.ts";
import { createShellRenderers } from "../../../../src/core/tools/renderers/bash.ts";
import { editRenderers } from "../../../../src/core/tools/renderers/edit.ts";
import { readRenderers } from "../../../../src/core/tools/renderers/read.ts";
import { grepRenderers } from "../../../../src/core/tools/renderers/search/grep.ts";
import { lsRenderers } from "../../../../src/core/tools/renderers/search/ls.ts";
import { writeRenderers } from "../../../../src/core/tools/renderers/write.ts";
import { keyHint, keyText } from "../../../../src/modes/interactive/components/widgets/keybinding-hints.ts";
import { initTheme, type Theme } from "../../../../src/modes/interactive/theme/theme.ts";

const passthroughTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

function makeContext(args: Record<string, unknown>): ToolRenderContext {
	return {
		args,
		toolCallId: "call-sanitize-1",
		invalidate: () => {},
		lastComponent: undefined,
		state: {},
		cwd: "/tmp/project",
		executionStarted: false,
		// An incomplete call never starts the edit preview, which would read the file.
		argsComplete: false,
		isPartial: true,
		expanded: false,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		keyText,
		keyHint,
	};
}

// OSC 52 (clipboard), CSI clear, C1 CSI and a bare BEL: none may reach the terminal.
const attack = "\x1b]52;c;QQ==\x07\x1b[2J\u009b31m\x07";

const cases: Array<[string, ToolRenderers, Record<string, unknown>]> = [
	["grep", grepRenderers, { pattern: `a${attack}b`, path: `p${attack}q`, glob: `g${attack}h`, limit: `1${attack}` }],
	["ls", lsRenderers, { path: `p${attack}q`, limit: `1${attack}` }],
	["read", readRenderers, { path: `p${attack}q` }],
	["write", writeRenderers, { path: `p${attack}q.txt`, content: `x${attack}y` }],
	["edit", editRenderers, { path: `p${attack}q` }],
	["bash", createShellRenderers("$"), { command: `echo ${attack}hi`, timeout: `5${attack}` }],
];

describe("built-in tool call headers drop terminal sequences from model-controlled text (S01R0-018)", () => {
	beforeAll(() => {
		initTheme("dark");
		// OSC 8 hyperlinks carry ESC by design; the check below is about attacker bytes.
		setCapabilities({ ...getCapabilities(), hyperlinks: false });
	});
	afterAll(() => resetCapabilitiesCache());

	it.each(cases)("%s", (_name, renderers, args) => {
		const component = renderers.renderCall?.(args, passthroughTheme, makeContext(args));
		expect(component).toBeDefined();
		// Theme SGR is the renderer's own; everything else must be printable.
		const rendered = (component?.render(200).join("\n") ?? "").replace(/\x1b\[[0-9;:]*m/g, "");

		expect(rendered).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
		expect(rendered).not.toContain("52;c;QQ==");
		expect(rendered).not.toContain("[2J");
		expect(rendered).not.toContain("31m");
	});
});
