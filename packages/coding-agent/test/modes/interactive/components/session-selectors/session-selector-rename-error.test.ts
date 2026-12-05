import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setKeybindings } from "@nycode/tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { type SessionInfo, SessionManager } from "../../../../../src/core/session/session-manager.ts";
import { SessionSelectorComponent } from "../../../../../src/modes/interactive/components/session-selectors/session-selector.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";

async function flushAsync(): Promise<void> {
	await new Promise<void>((resolve) => setTimeout(resolve, 25));
}

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
	return {
		path: overrides.path ?? `/tmp/${overrides.id}.jsonl`,
		id: overrides.id,
		cwd: overrides.cwd ?? "",
		name: overrides.name,
		created: overrides.created ?? new Date(0),
		modified: overrides.modified ?? new Date(0),
		messageCount: overrides.messageCount ?? 1,
		firstMessage: overrides.firstMessage ?? "hello",
		allMessagesText: overrides.allMessagesText ?? "hello",
	};
}

// Kitty keyboard protocol encoding for Ctrl+R
const CTRL_R = "\x1b[114;5u";

describe("session selector rename error handling (S06R1-6)", () => {
	const tempDirs: string[] = [];

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop()!;
			if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
		}
	});

	// S06R1-6: renameSession rejecting with EACCES must be caught inside confirmRename,
	// return the selector to list mode, render an error status in the header, and emit
	// no unhandledRejection.
	it("consumes renameSession rejections, exits rename mode, and displays a header error status (S06R1-6)", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			unhandled.push(reason);
		};
		process.on("unhandledRejection", onUnhandled);

		let selector: SessionSelectorComponent | undefined;
		try {
			const sessions = [makeSession({ id: "s1", name: "Old" })];
			let loads = 0;
			const keybindings = new KeybindingsManager();
			selector = new SessionSelectorComponent(
				async () => {
					loads++;
					return sessions;
				},
				async () => [],
				() => {},
				() => {},
				() => {},
				() => {},
				{
					renameSession: async () => {
						const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
						err.code = "EACCES";
						throw err;
					},
					showRenameHint: true,
					keybindings,
				},
			);
			await flushAsync();
			expect(loads).toBe(1);

			selector.getSessionList().handleInput(CTRL_R);
			selector.handleInput("X");
			selector.handleInput("\r");
			await flushAsync();

			expect(unhandled).toEqual([]);
			const output = selector.render(120).join("\n");
			expect(output).toContain("Resume Session");
			expect(output).not.toContain("Rename Session");
			expect(output).toContain("Failed to rename: EACCES: permission denied");
			expect(loads).toBe(1);
		} finally {
			// Clear the selector's status auto-hide timer via onCancel before leaving the test.
			selector?.getSessionList().onCancel?.();
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("surfaces synchronous SessionManager write failures without unhandled rejections (S06R1-6)", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			unhandled.push(reason);
		};
		process.on("unhandledRejection", onUnhandled);

		const tempDir = join(tmpdir(), `nycode-rename-err-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });
		tempDirs.push(tempDir);

		// A malformed session file causes SessionManager.open() inside session-selectors.ts's
		// renameSession callback to throw synchronously inside the async callback.
		const brokenPath = join(tempDir, "broken.jsonl");
		writeFileSync(brokenPath, "{corrupt json\n");

		let selector: SessionSelectorComponent | undefined;
		try {
			const sessions = [makeSession({ id: "broken", path: brokenPath, name: "Old" })];
			const keybindings = new KeybindingsManager();
			selector = new SessionSelectorComponent(
				async () => sessions,
				async () => [],
				() => {},
				() => {},
				() => {},
				() => {},
				{
					renameSession: async (sessionFilePath: string, nextName: string | undefined) => {
						const next = (nextName ?? "").trim();
						if (!next) return;
						const mgr = SessionManager.open(sessionFilePath);
						mgr.appendSessionInfo(next);
					},
					showRenameHint: true,
					keybindings,
				},
			);
			await flushAsync();

			selector.getSessionList().handleInput(CTRL_R);
			selector.handleInput("X");
			selector.handleInput("\r");
			await flushAsync();

			expect(unhandled).toEqual([]);
			const output = selector.render(120).join("\n");
			expect(output).toContain("Resume Session");
			expect(output).toContain("Failed to rename:");
		} finally {
			selector?.getSessionList().onCancel?.();
			process.off("unhandledRejection", onUnhandled);
		}
	});
});
