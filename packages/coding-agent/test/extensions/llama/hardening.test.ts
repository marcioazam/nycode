import { type Component, setKeybindings, type TUI } from "@nycode/tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExtensionCommandContext } from "../../../src/core/extensions/types.ts";
import { KeybindingsManager } from "../../../src/core/keybindings/keybindings.ts";
import { LlamaClient } from "../../../src/extensions/llama/client.ts";
import { type LlamaUi, showLlamaUi } from "../../../src/extensions/llama/ui.ts";
import { theme } from "../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../src/text/ansi.ts";

function mountLlamaUi(drive: (ui: LlamaUi) => Promise<void>): Component {
	let view: Component | undefined;
	const ctx = {
		ui: {
			custom: (factory: (tui: TUI, th: typeof theme, kb: KeybindingsManager, done: () => void) => Component) => {
				view = factory({ requestRender: () => {} } as unknown as TUI, theme, new KeybindingsManager(), () => {});
				return Promise.resolve();
			},
			notify: () => {},
		},
	} as unknown as ExtensionCommandContext;
	void showLlamaUi(ctx, drive);
	if (view === undefined) throw new Error("llama UI was not mounted");
	return view;
}

describe("llama UI terminal sanitization and progress clamping", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("sanitizes OSC/CSI/bidi sequences in model catalog, server URL, and status", () => {
		const view = mountLlamaUi(async (ui) => {
			await ui.showModels("http://127.0.0.1:8080/\u001b]52;c;QQ==\u0007\u202E", [
				{
					id: "org/\u001b]0;pwn\u0007model\u202E",
					status: { value: "loading" },
				},
			]);
		});

		const raw = view.render(120).join("\n");
		expect(raw).not.toContain("\u001b]52;");
		expect(raw).not.toContain("\u001b]0;");
		expect(raw).not.toContain("\u202E");
		const plain = stripAnsi(raw);
		expect(plain).toContain("org/model");
		expect(plain).toContain("loading");

		const statusView = mountLlamaUi(async (ui) => {
			ui.showStatus("Status\u001b]52;c;QQ==\u0007", "ready\u001b[2J\u202E");
		});
		const statusRaw = statusView.render(120).join("\n");
		expect(statusRaw).not.toContain("\u001b]52;");
		expect(statusRaw).not.toContain("\u001b[2J");
		expect(statusRaw).not.toContain("\u202E");
		expect(stripAnsi(statusRaw)).toContain("ready");
	});

	it("clamps progress percentage to [0%, 100%] and sanitizes progress fields", () => {
		let capturedUi: LlamaUi | undefined;
		const view = mountLlamaUi(async (ui) => {
			capturedUi = ui;
			await ui.progress({
				title: "Downloading\u001b]52;c;QQ==\u0007",
				model: "org/model\u001b[2J\u202E",
				message: "Downloading\u001b]0;title\u0007",
				detail: "200 / 100\u001b[31m",
				ratio: 1.5,
			});
		});

		const over = view.render(120).join("\n");
		expect(over).not.toContain("\u001b]52;");
		expect(over).not.toContain("\u001b]0;");
		expect(over).not.toContain("\u001b[2J");
		expect(over).not.toContain("\u202E");
		expect(stripAnsi(over)).toContain("100%");
		expect(stripAnsi(over)).not.toContain("150%");

		capturedUi?.updateProgress({
			title: "Downloading",
			model: "org/model",
			message: "Starting",
			ratio: -0.25,
		});
		const under = stripAnsi(view.render(120).join("\n"));
		expect(under).toContain("0%");
		expect(under).not.toContain("-25%");
	});
});

describe("LlamaClient.watch stream cleanup", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("cancels and releases the SSE reader when reading throws", async () => {
		let cancelled = false;
		const stream = new ReadableStream<Uint8Array>({
			pull() {
				throw new Error("stream interrupted");
			},
			cancel() {
				cancelled = true;
			},
		});
		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
		);
		const client = new LlamaClient("http://127.0.0.1:8080");

		await expect(client.watch(() => {})).rejects.toThrow("stream interrupted");
		expect(cancelled || !stream.locked).toBe(true);
		expect(stream.locked).toBe(false);
	});
});
