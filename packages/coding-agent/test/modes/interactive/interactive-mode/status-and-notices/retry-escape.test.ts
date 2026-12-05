import { Container } from "@nycode/tui";
import { describe, expect, test, vi } from "vitest";
import type { AgentSessionEvent } from "../../../../../src/core/agent-session/agent-session-types.ts";
import { InteractiveMode } from "../../../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

interface StoppableIndicator {
	stop?: () => void;
}

function createFakeInteractiveMode(originalOnEscape: () => void) {
	let activeIndicator: StoppableIndicator | undefined;
	const abortRetry = vi.fn();
	const showError = vi.fn();
	const mode = {
		isInitialized: true,
		footer: { invalidate: vi.fn() },
		programStatus: { handleEvent: vi.fn() },
		retryEscapeHandler: undefined as (() => void) | undefined,
		defaultEditor: { onEscape: originalOnEscape as (() => void) | undefined },
		session: { abortRetry },
		chatContainer: new Container(),
		outputPad: 1,
		ui: { requestRender: vi.fn() },
		showStatusIndicator: vi.fn((indicator: StoppableIndicator) => {
			activeIndicator?.stop?.();
			activeIndicator = indicator;
		}),
		clearStatusIndicator: vi.fn(() => {
			activeIndicator?.stop?.();
			activeIndicator = undefined;
		}),
		showError,
	};
	return { mode, abortRetry, showError };
}

describe("InteractiveMode auto-retry escape handler", () => {
	const handleEvent = Reflect.get(InteractiveMode.prototype, "handleEvent") as (
		this: ReturnType<typeof createFakeInteractiveMode>["mode"],
		event: AgentSessionEvent,
	) => Promise<void>;

	test("restores original Escape handler after consecutive auto_retry_start attempts and retry success", async () => {
		initTheme("dark");
		const originalOnEscape = vi.fn();
		const { mode, abortRetry } = createFakeInteractiveMode(originalOnEscape);

		await handleEvent.call(mode, {
			type: "auto_retry_start",
			attempt: 1,
			maxAttempts: 3,
			delayMs: 1000,
			errorMessage: "transient error 1",
		});
		expect(mode.defaultEditor.onEscape).not.toBe(originalOnEscape);

		await handleEvent.call(mode, {
			type: "auto_retry_start",
			attempt: 2,
			maxAttempts: 3,
			delayMs: 2000,
			errorMessage: "transient error 2",
		});
		mode.defaultEditor.onEscape?.();
		expect(abortRetry).toHaveBeenCalledTimes(1);
		expect(originalOnEscape).not.toHaveBeenCalled();

		await handleEvent.call(mode, {
			type: "auto_retry_end",
			success: true,
			attempt: 2,
		});

		expect(mode.defaultEditor.onEscape).toBe(originalOnEscape);
		expect(mode.retryEscapeHandler).toBeUndefined();
		mode.defaultEditor.onEscape?.();
		expect(originalOnEscape).toHaveBeenCalledTimes(1);
		expect(abortRetry).toHaveBeenCalledTimes(1);
	});

	test("restores original Escape handler after consecutive auto_retry_start attempts and final failure", async () => {
		initTheme("dark");
		const originalOnEscape = vi.fn();
		const { mode, abortRetry } = createFakeInteractiveMode(originalOnEscape);

		await handleEvent.call(mode, {
			type: "auto_retry_start",
			attempt: 1,
			maxAttempts: 2,
			delayMs: 1000,
			errorMessage: "transient error 1",
		});
		await handleEvent.call(mode, {
			type: "auto_retry_start",
			attempt: 2,
			maxAttempts: 2,
			delayMs: 2000,
			errorMessage: "transient error 2",
		});
		await handleEvent.call(mode, {
			type: "auto_retry_end",
			success: false,
			attempt: 2,
			finalError: "permanent failure",
		});

		expect(mode.defaultEditor.onEscape).toBe(originalOnEscape);
		expect(mode.retryEscapeHandler).toBeUndefined();
		mode.defaultEditor.onEscape?.();
		expect(originalOnEscape).toHaveBeenCalledTimes(1);
		expect(abortRetry).not.toHaveBeenCalled();
	});
});
