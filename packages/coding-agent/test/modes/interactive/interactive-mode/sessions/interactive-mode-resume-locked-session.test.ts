import { describe, expect, it, vi } from "vitest";
import { SessionLockError } from "../../../../../src/core/session/session-manager.ts";
import { InteractiveMode } from "../../../../../src/modes/interactive/interactive-mode.ts";

type ResumeContext = {
	clearStatusIndicator: () => void;
	runtimeHost: { switchSession: (sessionPath: string) => Promise<{ cancelled: boolean }> };
	showError: (message: string) => void;
	handleFatalRuntimeError: (prefix: string, error: unknown) => Promise<never>;
};

const handleResumeSession = (
	InteractiveMode.prototype as unknown as {
		handleResumeSession(this: ResumeContext, sessionPath: string): Promise<{ cancelled: boolean }>;
	}
).handleResumeSession;

describe("InteractiveMode /resume of a session another process is writing", () => {
	it("refuses with an error and keeps the current session instead of crashing", async () => {
		const sessionPath = "/sessions/busy.jsonl";
		const context: ResumeContext = {
			clearStatusIndicator: vi.fn(),
			// SessionManager.open takes the lock before the runtime tears the current session down.
			runtimeHost: {
				switchSession: vi.fn(async () => {
					throw new SessionLockError(sessionPath, 4242);
				}),
			},
			showError: vi.fn(),
			handleFatalRuntimeError: vi.fn(async () => {
				throw new Error("unexpected fatal error");
			}),
		};

		const result = await handleResumeSession.call(context, sessionPath);

		expect(result).toEqual({ cancelled: true });
		expect(context.handleFatalRuntimeError).not.toHaveBeenCalled();
		expect(context.showError).toHaveBeenCalledWith(expect.stringContaining("pid 4242"));
	});
});
