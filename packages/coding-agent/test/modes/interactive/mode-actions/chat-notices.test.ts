import { Container } from "@nycode/tui";
import { describe, expect, it } from "vitest";
import type { UsageEntry } from "../../../../src/core/session/session-manager.ts";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { chatMethods } from "../../../../src/modes/interactive/mode-actions/chat.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

function warmingEntry(note: string): UsageEntry {
	return {
		type: "usage",
		kind: "cache_warm",
		id: "u1",
		parentId: null,
		timestamp: "2026-12-03T00:00:00.000Z",
		provider: "anthropic",
		model: "claude-fable-5-1",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 },
		},
		note,
	};
}

describe("addCacheWarmingUsage", () => {
	it("keeps terminal escape sequences of a session-file note out of the transcript", () => {
		initTheme("dark");
		const mode = {
			chatContainer: new Container(),
			cacheWarmingNotice: undefined,
			settingsManager: {
				getNotices: () => ({ cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: true }),
			},
		};

		chatMethods.addCacheWarmingUsage.call(
			mode as unknown as InteractiveMode,
			warmingEntry("keep\u001b]52;c;ZXZpbA==\u0007alive"),
		);

		// Red without the sanitizer: the OSC 52 clipboard write reaches the rendered row.
		const output = mode.chatContainer.render(120).join("\n");
		expect(output).not.toContain("]52");
		expect(output).toContain("(keepalive)");
	});
});
