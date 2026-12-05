import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { formatNoModelsAvailableMessage } from "../../src/core/auth/auth-guidance.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { main } from "../../src/main.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";

// The real TUI would take over the terminal; keep only what main hands it.
vi.mock("../../src/modes/interactive/interactive-mode.ts", () => ({
	InteractiveMode: vi.fn(
		class {
			run = vi.fn(async () => {});
			stop = vi.fn();
			init = vi.fn(async () => {});
		},
	),
}));

const RETIRED = "Model gone/missing-model is no longer available; choose one with /model";
const tempDirs: string[] = [];
const ttyDescriptors = {
	stdin: Object.getOwnPropertyDescriptor(process.stdin, "isTTY"),
	stdout: Object.getOwnPropertyDescriptor(process.stdout, "isTTY"),
};

function setTTY(value: boolean): void {
	Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
	Object.defineProperty(process.stdout, "isTTY", { value, configurable: true });
}

function restoreTTY(): void {
	for (const [stream, key] of [
		[process.stdin, "stdin"],
		[process.stdout, "stdout"],
	] as const) {
		const descriptor = ttyDescriptors[key];
		if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
		else delete (stream as { isTTY?: boolean }).isTTY;
	}
}

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "nycode-main-fallback-"));
	tempDirs.push(dir);
	return dir;
}

/** Runs interactive startup and returns the options main passed to InteractiveMode. */
async function interactiveOptions(args: string[]): Promise<{
	modelFallbackMessage?: string;
	startupDiagnostics?: Array<{ type: string; message: string }>;
}> {
	vi.mocked(InteractiveMode).mockClear();
	await main(args);
	expect(InteractiveMode).toHaveBeenCalledTimes(1);
	return vi.mocked(InteractiveMode).mock.calls[0]?.[1] as never;
}

describe("main startup without a usable model (interactive)", () => {
	const savedAgentDir = process.env[ENV_AGENT_DIR];
	let root: string;
	let projectDir: string;

	beforeEach(() => {
		root = tempDir();
		projectDir = join(root, "project");
		mkdirSync(join(root, "agent"), { recursive: true });
		mkdirSync(projectDir, { recursive: true });
		process.env[ENV_AGENT_DIR] = join(root, "agent");
		vi.spyOn(process, "cwd").mockReturnValue(projectDir);
		setTTY(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		restoreTTY();
		if (savedAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = savedAgentDir;
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("shows the retired-model message once, as a startup warning, not again as login guidance", async () => {
		const file = seedRetiredSession();
		const options = await interactiveOptions(["--session", file]);

		expect(options.startupDiagnostics?.filter((d) => d.message === RETIRED)).toEqual([
			{ type: "warning", message: RETIRED },
		]);
		expect(options.modelFallbackMessage).toBeUndefined();
	});

	it("print mode exits 1 with the retired-model message instead of the login guidance", async () => {
		// A TTY stdin is not read for piped input; a non-TTY stdout selects print mode.
		Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
		const file = seedRetiredSession();
		const errors: string[] = [];
		vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
			errors.push(parts.join(" "));
		});
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new Error(`exit:${code}`);
		}) as never);

		await expect(main(["--session", file, "-p", "hi"])).rejects.toThrow("exit:1");

		expect(errors.some((line) => line.includes(RETIRED))).toBe(true);
		expect(errors.some((line) => line.includes(formatNoModelsAvailableMessage()))).toBe(false);
	});

	it("passes the login guidance to the UI, not as a warning, when no model exists at all", async () => {
		const options = await interactiveOptions([]);

		expect(options.modelFallbackMessage).toBe(formatNoModelsAvailableMessage());
		expect(options.startupDiagnostics?.some((d) => d.message === formatNoModelsAvailableMessage())).toBe(false);
	});

	/** A persisted session whose model is gone, with a registry that does have another model. */
	function seedRetiredSession(): string {
		writeFileSync(
			join(root, "agent", "models.json"),
			JSON.stringify({
				providers: {
					fake: {
						baseUrl: "http://127.0.0.1:9/v1",
						api: "openai-completions",
						apiKey: "test",
						models: [{ id: "fake-model" }],
					},
				},
			}),
		);
		const manager = SessionManager.create(projectDir, join(root, "sessions"));
		manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
		manager.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: "hi" }],
			api: "openai-completions",
			provider: "gone",
			model: "missing-model",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		});
		const file = manager.getSessionFile();
		if (!file) throw new Error("session was not persisted");
		manager.dispose();
		return file;
	}
});
