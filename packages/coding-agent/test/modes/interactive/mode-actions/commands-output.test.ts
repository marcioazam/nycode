import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Container } from "@nycode/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR, getDebugLogPath } from "../../../../src/config.ts";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { commandMethods } from "../../../../src/modes/interactive/mode-actions/commands.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

describe("slash command output", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-commands-test-"));
		vi.stubEnv(ENV_AGENT_DIR, agentDir);
		initTheme("dark");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(agentDir, { recursive: true, force: true });
	});

	it("/debug leaves the log readable by its owner only, also when an older log had the default mode", () => {
		const logPath = getDebugLogPath();
		fs.writeFileSync(logPath, "old", { mode: 0o644 });
		const mode = {
			ui: { terminal: { columns: 80, rows: 24 }, render: () => ["line"], requestRender: vi.fn() },
			session: { messages: [] },
			chatContainer: new Container(),
		};

		commandMethods.handleDebugCommand.call(mode as unknown as InteractiveMode);

		// Red without the chmod: an existing file keeps 0o644 (writeFileSync applies `mode` to new files only).
		if (process.platform !== "win32") expect(fs.statSync(logPath).mode & 0o777).toBe(0o600);
		expect(fs.readFileSync(logPath, "utf8")).toContain("Total lines: 1");
	});

	it("/name shows a session name from the session file without its terminal escape sequences", () => {
		const mode = {
			ui: { requestRender: vi.fn() },
			sessionManager: { getSessionName: () => "plan\u001b]52;c;ZXZpbA==\u0007B" },
			chatContainer: new Container(),
			showWarning: vi.fn(),
		};

		commandMethods.handleNameCommand.call(mode as unknown as InteractiveMode, "/name");

		// Red without the sanitizer: the OSC 52 clipboard write reaches the rendered row.
		const output = mode.chatContainer.render(80).join("\n");
		expect(output).not.toContain("]52");
		expect(output).toContain("Session name: planB");
	});
});
