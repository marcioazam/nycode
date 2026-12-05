import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type MissingSessionCwdChoice, MissingSessionCwdError } from "../../../../../src/core/session/session-cwd.ts";
import { SessionManager } from "../../../../../src/core/session/session-manager.ts";
import { InteractiveMode } from "../../../../../src/modes/interactive/interactive-mode.ts";

type ImportFromJsonl = (inputPath: string, cwdOverride?: string) => Promise<{ cancelled: boolean }>;
type SwitchSession = (sessionPath: string, options?: { cwdOverride?: string }) => Promise<{ cancelled: boolean }>;

type ImportContext = {
	clearStatusIndicator: () => void;
	getPathCommandArgument: unknown;
	showExtensionConfirm: (title: string, message: string) => Promise<boolean>;
	showExtensionSelector: (title: string, options: string[]) => Promise<string | undefined>;
	showStatus: (message: string) => void;
	showError: (message: string) => void;
	createProjectTrustContext: (cwd: string) => unknown;
	handleFatalRuntimeError: (prefix: string, error: unknown) => Promise<never>;
	promptForMissingSessionCwd: unknown;
	switchToForkedSession: unknown;
	sessionManager: SessionManager;
	runtimeHost: {
		importFromJsonl: ImportFromJsonl;
		switchSession: SwitchSession;
	};
};

type InteractiveModePrototype = {
	handleImportCommand(this: ImportContext, text: string): Promise<void>;
	getPathCommandArgument: unknown;
	promptForMissingSessionCwd: unknown;
	switchToForkedSession: unknown;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

function createTempDir(name: string): string {
	const dir = join(tmpdir(), `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

describe("InteractiveMode /import with a missing session cwd", () => {
	const cleanupPaths: string[] = [];

	afterEach(() => {
		for (const path of cleanupPaths.splice(0)) {
			rmSync(path, { recursive: true, force: true });
		}
	});

	function setup(options: { choice: MissingSessionCwdChoice | undefined; recoveryError?: Error }) {
		const currentCwd = createTempDir("nycode-import-missing-cwd");
		const missingCwd = join(currentCwd, "renamed-away");
		const oldSessionDir = createTempDir("nycode-import-missing-cwd-old");
		const currentSessionDir = createTempDir("nycode-import-missing-cwd-current");
		cleanupPaths.push(currentCwd, oldSessionDir, currentSessionDir);

		const sessionPath = join(oldSessionDir, "orphan.jsonl");
		const original = `${JSON.stringify({ type: "session", version: 3, id: "orphan", timestamp: new Date().toISOString(), cwd: missingCwd })}\n${JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: new Date().toISOString(), message: { role: "user", content: "hello", timestamp: 1 } })}\n`;
		writeFileSync(sessionPath, original);

		const importFromJsonl = vi.fn<ImportFromJsonl>(async (path, cwdOverride) => {
			if (cwdOverride === undefined) {
				throw new MissingSessionCwdError({
					sessionFile: path,
					sessionCwd: missingCwd,
					fallbackCwd: currentCwd,
				});
			}
			if (options.recoveryError) {
				throw options.recoveryError;
			}
			return { cancelled: false };
		});

		const switchSession = vi.fn<SwitchSession>(async () => {
			if (options.recoveryError) {
				throw options.recoveryError;
			}
			return { cancelled: false };
		});

		const showStatus = vi.fn();
		const showError = vi.fn();
		const handleFatalRuntimeError = vi.fn(async (): Promise<never> => {
			throw new Error("unexpected fatal error");
		});

		const context: ImportContext = {
			clearStatusIndicator: vi.fn(),
			getPathCommandArgument: interactiveModePrototype.getPathCommandArgument,
			showExtensionConfirm: vi.fn(async () => true),
			showExtensionSelector: vi.fn(
				async (_title: string, labels: string[]) => labels[["continue", "fork", undefined].indexOf(options.choice)],
			),
			showStatus,
			showError,
			createProjectTrustContext: vi.fn(),
			handleFatalRuntimeError,
			promptForMissingSessionCwd: interactiveModePrototype.promptForMissingSessionCwd,
			switchToForkedSession: interactiveModePrototype.switchToForkedSession,
			sessionManager: SessionManager.create(currentCwd, currentSessionDir),
			runtimeHost: {
				importFromJsonl,
				switchSession,
			},
		};

		return { context, currentCwd, sessionPath, importFromJsonl, switchSession, showStatus, handleFatalRuntimeError };
	}

	it("continues the import in the fallback cwd when chosen", async () => {
		const { context, currentCwd, sessionPath, importFromJsonl, showStatus } = setup({
			choice: "continue",
		});

		await interactiveModePrototype.handleImportCommand.call(context, `/import ${sessionPath}`);

		expect(importFromJsonl).toHaveBeenNthCalledWith(2, sessionPath, currentCwd);
		expect(showStatus).toHaveBeenCalledWith(`Session imported from: ${sessionPath}`);
	});

	it("routes a failing continue-recovery import through the fatal handler", async () => {
		const recoveryError = new Error("disk full");
		const { context, sessionPath, handleFatalRuntimeError } = setup({
			choice: "continue",
			recoveryError,
		});

		await expect(
			interactiveModePrototype.handleImportCommand.call(context, `/import ${sessionPath}`),
		).rejects.toThrow("unexpected fatal error");
		expect(handleFatalRuntimeError).toHaveBeenCalledWith("Failed to import session", recoveryError);
	});

	it("routes a failing fork-recovery import through the fatal handler", async () => {
		const recoveryError = new Error("disk full");
		const { context, sessionPath, handleFatalRuntimeError } = setup({
			choice: "fork",
			recoveryError,
		});

		await expect(
			interactiveModePrototype.handleImportCommand.call(context, `/import ${sessionPath}`),
		).rejects.toThrow("unexpected fatal error");
		expect(handleFatalRuntimeError).toHaveBeenCalledWith("Failed to import session", recoveryError);
	});
});
