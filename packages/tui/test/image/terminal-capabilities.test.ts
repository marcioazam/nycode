// Terminal capability detection from the environment and its overrides.
import assert from "node:assert";
import { describe, it } from "node:test";
import {
	detectCapabilities,
	getCapabilities,
	resetCapabilitiesCache,
	setCapabilityOverrides,
} from "../../src/image/terminal-image.ts";

const ENV_KEYS = [
	"TERM",
	"TERM_PROGRAM",
	"ORCA_IMAGE_PROTOCOL",
	"TERMINAL_EMULATOR",
	"COLORTERM",
	"TMUX",
	"KITTY_WINDOW_ID",
	"GHOSTTY_RESOURCES_DIR",
	"WEZTERM_PANE",
	"ITERM_SESSION_ID",
	"WT_SESSION",
	"ALACRITTY_WINDOW_ID",
	"CMUX_WORKSPACE_ID",
	"WARP_SESSION_ID",
	"WARP_TERMINAL_SESSION_UUID",
	"NYCODE_HYPERLINKS",
	"NYCODE_IMAGE_PROTOCOL",
	"NYCODE_TRUE_COLOR",
] as const;

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
	const saved: Record<string, string | undefined> = {};
	for (const key of ENV_KEYS) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
	try {
		for (const [k, v] of Object.entries(overrides)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		return fn();
	} finally {
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
	}
}

describe("detectCapabilities", () => {
	it("defaults to hyperlinks: false for unknown terminals", () => {
		withEnv({}, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, false);
			assert.strictEqual(caps.images, null);
		});
	});

	it("applies environment overrides", () => {
		assert.deepStrictEqual(
			withEnv({ NYCODE_HYPERLINKS: "1", NYCODE_IMAGE_PROTOCOL: "kitty", NYCODE_TRUE_COLOR: "1" }, () =>
				detectCapabilities(),
			),
			{ images: "kitty", trueColor: true, hyperlinks: true },
		);
		assert.deepStrictEqual(
			withEnv(
				{
					TERM_PROGRAM: "iterm.app",
					NYCODE_HYPERLINKS: "0",
					NYCODE_IMAGE_PROTOCOL: "none",
					NYCODE_TRUE_COLOR: "0",
				},
				() => detectCapabilities(),
			),
			{ images: null, trueColor: false, hyperlinks: false },
		);
	});

	it("preserves auto-detection for auto environment overrides", () => {
		assert.deepStrictEqual(
			withEnv(
				{
					TERM_PROGRAM: "ghostty",
					NYCODE_HYPERLINKS: "auto",
					NYCODE_IMAGE_PROTOCOL: "auto",
					NYCODE_TRUE_COLOR: "auto",
				},
				() => detectCapabilities(),
			),
			{ images: "kitty", trueColor: true, hyperlinks: true },
		);
	});

	it("applies and clears programmatic overrides", () => {
		withEnv({ NYCODE_HYPERLINKS: "1", NYCODE_IMAGE_PROTOCOL: "kitty", NYCODE_TRUE_COLOR: "1" }, () => {
			setCapabilityOverrides({ images: null, trueColor: false, hyperlinks: false });
			try {
				assert.deepStrictEqual(getCapabilities(), { images: null, trueColor: false, hyperlinks: false });
				setCapabilityOverrides({});
				assert.deepStrictEqual(getCapabilities(), { images: "kitty", trueColor: true, hyperlinks: true });
			} finally {
				setCapabilityOverrides({});
				resetCapabilitiesCache();
			}
		});
	});

	it("bypasses the tmux probe when hyperlinks are overridden", () => {
		let probed = false;
		const caps = withEnv(
			{ TMUX: "/tmp/tmux-1000/default,1234,0", NYCODE_HYPERLINKS: "1", NYCODE_IMAGE_PROTOCOL: "kitty" },
			() =>
				detectCapabilities(() => {
					probed = true;
					return false;
				}),
		);
		assert.strictEqual(probed, false);
		assert.strictEqual(caps.hyperlinks, true);
		assert.strictEqual(caps.images, "kitty");
	});

	it("enables hyperlinks under tmux when the client forwards them", () => {
		withEnv({ TMUX: "/tmp/tmux-1000/default,1234,0", TERM_PROGRAM: "ghostty" }, () => {
			const caps = detectCapabilities(() => true);
			assert.strictEqual(caps.hyperlinks, true);
			assert.strictEqual(caps.images, null);
		});
	});

	it("disables hyperlinks under tmux when the client does not forward them", () => {
		withEnv({ TMUX: "/tmp/tmux-1000/default,1234,0", TERM_PROGRAM: "ghostty" }, () => {
			const caps = detectCapabilities(() => false);
			assert.strictEqual(caps.hyperlinks, false);
			assert.strictEqual(caps.images, null);
		});
	});

	it("checks tmux capability when TERM starts with 'tmux'", () => {
		withEnv({ TERM: "tmux-256color", TERM_PROGRAM: "iterm.app" }, () => {
			const caps = detectCapabilities(() => true);
			assert.strictEqual(caps.hyperlinks, true);
			assert.strictEqual(caps.images, null);

			const caps2 = detectCapabilities(() => false);
			assert.strictEqual(caps2.hyperlinks, false);
		});
	});

	it("forces hyperlinks: false when TERM starts with 'screen'", () => {
		withEnv({ TERM: "screen-256color" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, false);
			assert.strictEqual(caps.images, null);
		});
	});

	// #10618
	it("ignores an inherited COLORTERM under screen", () => {
		withEnv({ TERM: "screen.xterm-256color", COLORTERM: "truecolor" }, () => {
			assert.strictEqual(detectCapabilities().trueColor, false);
		});
		// A direct-color terminfo entry is set inside screen, so it still counts.
		withEnv({ TERM: "screen-direct" }, () => {
			assert.strictEqual(detectCapabilities().trueColor, true);
		});
	});

	// #10573
	it("enables hyperlinks and Kitty images for Herdr", () => {
		withEnv({ TERM_PROGRAM: "herdr", TERM: "xterm-256color", COLORTERM: "truecolor", KITTY_WINDOW_ID: "1" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.trueColor, true);
		});
		withEnv({ TERM_PROGRAM: "herdr", NYCODE_HYPERLINKS: "0" }, () => {
			assert.strictEqual(detectCapabilities().hyperlinks, false);
		});
	});

	// #11131
	it("enables hyperlinks without images for Rex", () => {
		withEnv({ TERM_PROGRAM: "rex", TERM: "xterm-256color", KITTY_WINDOW_ID: "1" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.trueColor, true);
		});
		withEnv({ TERM_PROGRAM: "rex", NYCODE_HYPERLINKS: "0" }, () => {
			assert.strictEqual(detectCapabilities().hyperlinks, false);
		});
	});

	it("keeps images disabled for Orca without an image capability signal", () => {
		withEnv({ TERM_PROGRAM: "Orca" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.images, null);
		});
	});

	it("enables images and hyperlinks for Orca advertising Kitty support", () => {
		withEnv({ TERM_PROGRAM: "Orca", ORCA_IMAGE_PROTOCOL: "kitty" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables hyperlinks for Ghostty", () => {
		withEnv({ TERM_PROGRAM: "ghostty" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("does not disable Ghostty images solely because cmux is present", () => {
		withEnv({ TERM_PROGRAM: "ghostty", CMUX_WORKSPACE_ID: "workspace" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables hyperlinks for Kitty", () => {
		withEnv({ KITTY_WINDOW_ID: "1" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables hyperlinks for WezTerm", () => {
		withEnv({ WEZTERM_PANE: "0" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables images and hyperlinks for Warp via TERM_PROGRAM", () => {
		withEnv({ TERM_PROGRAM: "WarpTerminal" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables images and hyperlinks for Warp via WARP_SESSION_ID", () => {
		withEnv({ WARP_SESSION_ID: "some-session-id" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables images and hyperlinks for Warp via WARP_TERMINAL_SESSION_UUID", () => {
		withEnv({ WARP_TERMINAL_SESSION_UUID: "d0e1a2e5-7ca7-44cd-9037-ac7222011161" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.images, "kitty");
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("disables images for Warp inside tmux", () => {
		withEnv(
			{
				TERM_PROGRAM: "WarpTerminal",
				TMUX: "/tmp/tmux-1000/default,1234,0",
				TERM: "tmux-256color",
			},
			() => {
				const caps = detectCapabilities(() => true);
				assert.strictEqual(caps.images, null);
				assert.strictEqual(caps.hyperlinks, true);
			},
		);
	});

	it("enables hyperlinks for iTerm2", () => {
		withEnv({ TERM_PROGRAM: "iterm.app" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables hyperlinks for VSCode", () => {
		withEnv({ TERM_PROGRAM: "vscode" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.hyperlinks, true);
		});
	});

	it("enables hyperlinks for Alacritty without TERM_PROGRAM", () => {
		withEnv({ TERM: "alacritty", COLORTERM: "truecolor" }, () => {
			assert.deepStrictEqual(detectCapabilities(), { images: null, trueColor: true, hyperlinks: true });
		});
		withEnv({ TERM: "xterm-256color", COLORTERM: "truecolor", ALACRITTY_WINDOW_ID: "1" }, () => {
			assert.deepStrictEqual(detectCapabilities(), { images: null, trueColor: true, hyperlinks: true });
		});
	});

	it("enables Alacritty capabilities for Zed", () => {
		withEnv({ TERM_PROGRAM: "zed" }, () => {
			assert.deepStrictEqual(detectCapabilities(), { images: null, trueColor: true, hyperlinks: true });
		});
	});

	it("enables truecolor and hyperlinks for Windows Terminal outside multiplexers", () => {
		withEnv({ WT_SESSION: "session", TERM: "xterm-256color" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, true);
			assert.strictEqual(caps.images, null);
		});
	});

	it("enables truecolor without hyperlinks for JetBrains terminal", () => {
		withEnv({ TERMINAL_EMULATOR: "JetBrains-JediTerm", TERM: "xterm-256color" }, () => {
			const caps = detectCapabilities();
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, false);
			assert.strictEqual(caps.images, null);
		});
	});

	it("does not inherit Windows Terminal truecolor through tmux", () => {
		withEnv({ WT_SESSION: "session", TMUX: "/tmp/tmux-1000/default,1234,0", TERM: "tmux-256color" }, () => {
			const caps = detectCapabilities(() => false);
			assert.strictEqual(caps.trueColor, false);
			assert.strictEqual(caps.hyperlinks, false);
			assert.strictEqual(caps.images, null);
		});
	});

	it("trusts explicit truecolor hints through tmux", () => {
		withEnv({ COLORTERM: "truecolor", TMUX: "/tmp/tmux-1000/default,1234,0", TERM: "tmux-256color" }, () => {
			const caps = detectCapabilities(() => false);
			assert.strictEqual(caps.trueColor, true);
			assert.strictEqual(caps.hyperlinks, false);
			assert.strictEqual(caps.images, null);
		});
	});

	it("detects truecolor from direct-color TERM values", () => {
		withEnv({ TERM: "xterm-direct" }, () => {
			assert.strictEqual(detectCapabilities(() => false).trueColor, true);
		});
	});
});
