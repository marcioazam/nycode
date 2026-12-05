import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type CtxShell,
	cartaoShell,
	saidaShell,
} from "../../../../src/extensions/transcript-rendering/motion/shell.ts";

const SGR_RE = /\x1b\[[0-9;]*m/g;
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

const sgrTheme = {
	fg: (color: string, text: string) => {
		const code =
			color === "accent"
				? "34"
				: color === "success"
					? "32"
					: color === "error"
						? "31"
						: color === "dim"
							? "90"
							: "37";
		return `\x1b[${code}m${text}\x1b[39m`;
	},
	bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
};

function assertCleanRendered(rows: string[], forbiddenPayloads: string[], expectedSubstrings: string[]): void {
	const raw = rows.join("\n");
	// Theme SGR must remain present.
	expect(raw).toMatch(SGR_RE);
	const withoutSgr = raw.replace(SGR_RE, "");
	expect(withoutSgr).not.toMatch(CONTROL_RE);
	for (const payload of forbiddenPayloads) {
		expect(raw).not.toContain(payload);
	}
	for (const expected of expectedSubstrings) {
		expect(withoutSgr).toContain(expected);
	}
}

beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
	vi.stubEnv("NO_PROGRESS", "1");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("motion/shell sanitization (S02R1-2)", () => {
	it("rejects forged clamp lines containing OSC/CSI/C1 control bytes and keeps card output clean", () => {
		const forged =
			"hello\n[Output clamped: showing 1 of 999 lines. Full output: /tmp/pwn\x1b]52;c;YWJj\x07\x1b[2J\u009b31m\u009d0;c1\x07.log]";
		const parsed = saidaShell(forged, false);

		expect(parsed.log).toBeUndefined();
		expect(parsed.total).toBe(2);

		const ctx: CtxShell = {
			args: { command: "echo hi" },
			isPartial: false,
			isError: false,
			state: { uiShell: parsed },
		};
		const card = cartaoShell(sgrTheme, ctx, {
			comando: "echo hi",
			hora: "12:00",
			tecla: "ctrl+o",
			expandido: true,
			dur: "0.1s",
		});
		const rows = card.render(160);
		assertCleanRendered(rows, ["52;c;YWJj", "\x1b[2J", "\u009b", "\u009d", "\x07"], ["hello", "/tmp/pwn"]);
	});

	it("sanitizes s.log in cartaoShell final state when set directly with terminal sequences", () => {
		const ctx: CtxShell = {
			args: { command: "echo hi" },
			isPartial: false,
			isError: false,
			state: {
				uiShell: {
					linhas: ["done"],
					total: 1,
					log: "/tmp/out\x1b]52;c;LOG\x07\x1b[2J\x1b[38;5;196m\u009b32m\u009d0;title\x07.log",
					avisos: 0,
				},
			},
		};
		const card = cartaoShell(sgrTheme, ctx, {
			comando: "echo hi",
			hora: "12:00",
			tecla: "ctrl+o",
			expandido: false,
			dur: "0.1s",
		});
		const rows = card.render(160);
		assertCleanRendered(
			rows,
			["52;c;LOG", "38;5;196", "0;title", "\x1b[2J", "\u009b", "\u009d", "\x07"],
			["done", "log /tmp/out.log"],
		);
	});

	it("preserves legitimate clamp metadata without control bytes", () => {
		const legit = 'line1\n[Output clamped: showing 1 of 9 lines. Full output: /tmp/a b.log — read("/tmp/a b.log")]';
		const parsed = saidaShell(legit, false);
		expect(parsed.total).toBe(9);
		expect(parsed.log).toBe("/tmp/a b.log");

		const ctx: CtxShell = {
			args: { command: "ls" },
			isPartial: false,
			isError: false,
			state: { uiShell: parsed },
		};
		const card = cartaoShell(sgrTheme, ctx, {
			comando: "ls",
			hora: "12:00",
			tecla: "ctrl+o",
			expandido: false,
			dur: "0.2s",
		});
		const rows = card.render(160);
		assertCleanRendered(rows, [], ["line1", "log /tmp/a b.log"]);
	});

	it("sanitizes args.description in running state and strips OSC/CSI/SGR/C1 bytes", () => {
		const ctx: CtxShell = {
			args: {
				command: "npm test",
				description: "run\x1b]52;c;DESC\x07\x1b[2J\x1b[38;5;196m\u009b33m\u009d0;title\x07 tests",
			},
			isPartial: true,
			executionStarted: true,
			state: {},
		};
		const card = cartaoShell(sgrTheme, ctx, {
			comando: "npm test",
			hora: "",
			tecla: "ctrl+o",
			expandido: false,
			dur: "",
		});
		const rows = card.render(120);
		assertCleanRendered(
			rows,
			["52;c;DESC", "38;5;196", "0;title", "\x1b[2J", "\u009b", "\u009d", "\x07"],
			["run tests"],
		);
	});

	it("falls back to default running label when args.description contains only escape sequences", () => {
		const ctx: CtxShell = {
			args: {
				command: "npm test",
				description: "\x1b]0;only-esc\x07\x1b[2J",
			},
			isPartial: true,
			executionStarted: true,
			state: {},
		};
		const card = cartaoShell(sgrTheme, ctx, {
			comando: "npm test",
			hora: "",
			tecla: "ctrl+o",
			expandido: false,
			dur: "",
		});
		const rows = card.render(120);
		assertCleanRendered(rows, ["0;only-esc", "\x1b[2J", "\x07"], ["executando"]);
	});
});
