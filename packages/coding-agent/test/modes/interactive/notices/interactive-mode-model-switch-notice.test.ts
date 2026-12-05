import type { AssistantMessage } from "@nycode/ai";
import { describe, expect, it, vi } from "vitest";
import type { SessionEntry } from "../../../../src/core/session/session-manager.ts";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { lifecycleMethods } from "../../../../src/modes/interactive/mode-actions/lifecycle.ts";
import { cacheLossNotice } from "../../../../src/modes/interactive/mode-actions/selectors.ts";

type SwitchModel = Parameters<typeof cacheLossNotice>[1];

/** The mode as the helper reads it: the branch and the price source. */
function modeWith(branch: SessionEntry[]): InteractiveMode {
	return {
		sessionManager: { getBranch: () => branch },
		session: { modelRuntime: { getModel: () => undefined } },
	} as unknown as InteractiveMode;
}

describe("cacheLossNotice (model-switch status suffix)", () => {
	// One minute old: well inside the 5 min cache TTL at any real clock.
	const warm = {
		type: "message",
		id: "a",
		parentId: null,
		timestamp: "",
		message: {
			role: "assistant",
			content: [],
			provider: "test",
			model: "test-model",
			usage: { input: 2_000, output: 10, cacheRead: 150_000, cacheWrite: 30_000, totalTokens: 0 },
			stopReason: "stop",
			timestamp: Date.now() - 60_000,
		} as unknown as AssistantMessage,
	} as SessionEntry;
	const other = { provider: "test", id: "other-model" } as SwitchModel;
	const same = { provider: "test", id: "test-model" } as SwitchModel;

	it("names the uncached prompt tokens for a warm branch and another model", () => {
		expect(cacheLossNotice(modeWith([warm]), other)).toBe(" · ~182k tokens uncached on the next request");
	});

	it("is empty when the switch loses no warm cache", () => {
		expect(cacheLossNotice(modeWith([warm]), same)).toBe("");
		expect(cacheLossNotice(modeWith([]), other)).toBe("");
	});

	it("ctrl+p (cycleModel) appends it to the switch status", async () => {
		const showStatus = vi.fn();
		const mode = {
			sessionManager: { getBranch: () => [warm] },
			session: {
				modelRuntime: { getModel: () => undefined },
				cycleModel: async () => ({ model: { ...other, name: "Other", reasoning: true }, thinkingLevel: "high" }),
			},
			footer: { invalidate: vi.fn() },
			updateEditorBorderColor: vi.fn(),
			maybeWarnAboutAnthropicSubscriptionAuth: vi.fn(),
			showStatus,
		} as unknown as InteractiveMode;
		await lifecycleMethods.cycleModel.call(mode, "forward");
		expect(showStatus).toHaveBeenCalledWith(
			"Switched to Other (thinking: high) · ~182k tokens uncached on the next request",
		);
	});
});
