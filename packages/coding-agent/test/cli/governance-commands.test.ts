import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { Agent } from "@nycode/agent-core";
import { type AssistantMessage, createAssistantMessageEventStream, type Model } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../../src/cli/args/args.ts";
import { isBareMode } from "../../src/cli/args/bare-mode.ts";
import {
	type collectDoctorReport,
	parseDurationMs,
	runDoctorCommand,
	runPurgeCommand,
} from "../../src/cli/governance-commands.ts";
import { createSessionManager } from "../../src/cli/startup/session-selection.ts";
import { AgentSession } from "../../src/core/agent-session/agent-session.ts";
import { ModelRuntime } from "../../src/core/models/model-runtime.ts";
import { DefaultResourceLoader } from "../../src/core/resources/resource-loader.ts";
import { getDefaultSessionDirPath, SessionManager } from "../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../src/core/settings/settings-manager.ts";
import { setManagedSettingsPath } from "../../src/extensions/_shared/settings/managed-settings.ts";
import { loadMcpConfig } from "../../src/extensions/mcp/config.ts";
import { autoMemoryEnabled } from "../../src/extensions/memory/index.ts";
import { childNestingEnv, claimSpawns } from "../../src/extensions/subagent/nesting/index.ts";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	setManagedSettingsPath(undefined);
	delete process.env.NYCODE_BARE;
	delete process.env.NYCODE_MAX_BUDGET_USD;
	vi.restoreAllMocks();
	for (const dir of tempDirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("nycode doctor", () => {
	it("returns exit 0 on healthy config and never prints secret values", () => {
		const root = makeTmp("nycode-doctor-ok-");
		const cwd = path.join(root, "project");
		const agentDir = path.join(root, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(agentDir, { recursive: true });
		fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
		fs.writeFileSync(
			path.join(agentDir, "auth.json"),
			JSON.stringify({ anthropic: { type: "api_key", key: "sk-super-secret-value-12345" } }),
		);
		setManagedSettingsPath(path.join(root, "no-managed.json"));

		const out: string[] = [];
		const code = runDoctorCommand(["--json"], {
			cwd,
			agentDir,
			stdout: (line) => out.push(line),
			stderr: () => {},
		});
		expect(code).toBe(0);
		const joined = out.join("\n");
		expect(joined).not.toContain("sk-super-secret-value-12345");
		const report = JSON.parse(joined) as ReturnType<typeof collectDoctorReport>;
		expect(report.ok).toBe(true);
	});

	it("returns exit 1 when settings.json or managed-settings.json is invalid JSON", () => {
		const root = makeTmp("nycode-doctor-bad-");
		const cwd = path.join(root, "project");
		const agentDir = path.join(root, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(agentDir, { recursive: true });
		fs.writeFileSync(path.join(agentDir, "settings.json"), "{ invalid json");
		setManagedSettingsPath(path.join(root, "no-managed.json"));

		const out: string[] = [];
		const code = runDoctorCommand([], {
			cwd,
			agentDir,
			stdout: (line) => out.push(line),
			stderr: () => {},
		});
		expect(code).toBe(1);
		expect(out.join("\n")).toContain("settings.json");
	});
});

describe("nycode purge", () => {
	it("parses duration suffixes correctly", () => {
		expect(parseDurationMs("2d")).toBe(2 * 86_400_000);
		expect(parseDurationMs("3h")).toBe(3 * 3_600_000);
		expect(parseDurationMs("15m")).toBe(15 * 60_000);
		expect(parseDurationMs("0d")).toBeUndefined();
		expect(parseDurationMs("bad")).toBeUndefined();
	});

	it("--dry-run is strictly read-only and does not create missing session directories", async () => {
		const root = makeTmp("nycode-purge-ro-");
		const cwd = path.join(root, "project");
		const agentDir = path.join(root, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(agentDir, { recursive: true });

		const out: string[] = [];
		const code = await runPurgeCommand(["--dry-run"], {
			cwd,
			agentDir,
			isTTY: false,
			stdout: (line) => out.push(line),
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(fs.existsSync(getDefaultSessionDirPath(cwd, agentDir))).toBe(false);
	});

	it("refuses in non-TTY without --yes and purges matching files with --yes / --older-than", async () => {
		const root = makeTmp("nycode-purge-run-");
		const cwd = path.join(root, "project");
		const agentDir = path.join(root, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		const sessionDir = getDefaultSessionDirPath(cwd, agentDir);
		fs.mkdirSync(sessionDir, { recursive: true });
		const oldFile = path.join(sessionDir, "old.jsonl");
		const freshFile = path.join(sessionDir, "fresh.jsonl");
		fs.writeFileSync(oldFile, '{"type":"session"}\n');
		fs.writeFileSync(freshFile, '{"type":"session"}\n');
		const oldTime = new Date(Date.now() - 10 * 86_400_000);
		fs.utimesSync(oldFile, oldTime, oldTime);

		const orphanCp = path.join(agentDir, "checkpoints", "orphan-session-id");
		fs.mkdirSync(orphanCp, { recursive: true });
		fs.writeFileSync(path.join(orphanCp, "HEAD"), "ref: refs/heads/main\n");
		fs.utimesSync(orphanCp, oldTime, oldTime);

		const errLines: string[] = [];
		const refused = await runPurgeCommand([], {
			cwd,
			agentDir,
			isTTY: false,
			stdout: () => {},
			stderr: (line) => errLines.push(line),
		});
		expect(refused).toBe(1);
		expect(fs.existsSync(oldFile)).toBe(true);

		const out: string[] = [];
		const purged = await runPurgeCommand(["--older-than", "5d", "--yes"], {
			cwd,
			agentDir,
			isTTY: false,
			stdout: (line) => out.push(line),
			stderr: () => {},
		});
		expect(purged).toBe(0);
		expect(fs.existsSync(oldFile)).toBe(false);
		expect(fs.existsSync(orphanCp)).toBe(false);
		expect(fs.existsSync(freshFile)).toBe(true);
	});
});

describe("nycode purge confirmation prompt", () => {
	function setupPurge() {
		const root = makeTmp("nycode-purge-confirm-");
		const cwd = path.join(root, "project");
		const agentDir = path.join(root, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		const sessionDir = getDefaultSessionDirPath(cwd, agentDir);
		fs.mkdirSync(sessionDir, { recursive: true });
		const file = path.join(sessionDir, "a.jsonl");
		fs.writeFileSync(file, '{"type":"session"}\n');
		const input = new PassThrough();
		vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
		vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const out: string[] = [];
		const run = () =>
			runPurgeCommand([], { cwd, agentDir, isTTY: true, stdout: (line) => out.push(line), stderr: () => {} });
		return { file, input, out, run };
	}

	it("answers no on EOF (Ctrl+D) instead of leaving the prompt pending", async () => {
		const { file, input, out, run } = setupPurge();
		const done = run();
		input.end();
		await expect(done).resolves.toBe(0);
		expect(out).toContain("Aborted.");
		expect(fs.existsSync(file)).toBe(true);
		input.destroy();
	});

	it("purges after a y answer and keeps the files after any other answer", async () => {
		const declined = setupPurge();
		const declinedRun = declined.run();
		declined.input.write("maybe\n");
		await expect(declinedRun).resolves.toBe(0);
		expect(declined.out).toContain("Aborted.");
		expect(fs.existsSync(declined.file)).toBe(true);
		declined.input.destroy();

		const accepted = setupPurge();
		const acceptedRun = accepted.run();
		accepted.input.write("y\n");
		await expect(acceptedRun).resolves.toBe(0);
		expect(fs.existsSync(accepted.file)).toBe(false);
		accepted.input.destroy();
	});
});

describe("--bare mode isolation with managed policy enforcement", () => {
	it("disables auto-memory and user/project MCP auto-discovery while keeping managed-mcp and --mcp-config", () => {
		expect(isBareMode({ NYCODE_BARE: "1" })).toBe(true);
		expect(autoMemoryEnabled(true, { NYCODE_BARE: "1" })).toBe(false);
		expect(autoMemoryEnabled(true, { NYCODE_BARE: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" })).toBe(true);

		const root = makeTmp("nycode-bare-mcp-");
		const cwd = path.join(root, "project");
		const agentDir = path.join(root, "agent");
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(agentDir, { recursive: true });
		fs.writeFileSync(
			path.join(agentDir, "mcp.json"),
			JSON.stringify({ mcpServers: { userSrv: { command: "echo", args: ["user"] } } }),
		);
		fs.writeFileSync(
			path.join(cwd, ".mcp.json"),
			JSON.stringify({ mcpServers: { projSrv: { command: "echo", args: ["proj"] } } }),
		);

		const bareNoManaged = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			bare: true,
			cliMcp: { servers: { cliSrv: { command: "echo", args: ["cli"] } }, strict: false },
			managedMcpFile: path.join(root, "no-managed-mcp.json"),
			managedSettings: {},
		});
		expect(bareNoManaged.servers.map((s) => s.name)).toEqual(["cliSrv"]);

		const managedMcpPath = path.join(root, "managed-mcp.json");
		fs.writeFileSync(
			managedMcpPath,
			JSON.stringify({ mcpServers: { corpSrv: { command: "echo", args: ["corp"] } } }),
		);
		const bareWithManaged = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			bare: true,
			managedMcpFile: managedMcpPath,
			managedSettings: {},
		});
		expect(bareWithManaged.servers.map((s) => s.name)).toEqual(["corpSrv"]);
	});
});

describe("non-interactive session guards (Finding 05)", () => {
	it("exits with code 1 instead of prompting for cross-project --session or --resume in print/json mode", async () => {
		const root = makeTmp("nycode-session-guard-");
		const projectA = path.join(root, "project-a");
		const projectB = path.join(root, "project-b");
		const agentDir = path.join(root, "agent");
		const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;
		fs.mkdirSync(projectA, { recursive: true });
		fs.mkdirSync(projectB, { recursive: true });
		const dirA = getDefaultSessionDirPath(projectA, agentDir);
		fs.mkdirSync(dirA, { recursive: true });

		try {
			const smA = SessionManager.create(projectA, dirA);
			smA.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
			const sessionId = smA.getSessionId();
			const settingsManager = SettingsManager.inMemory();

			const exitError = new Error("PROCESS_EXIT_1");
			const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
				if (code === 1) throw exitError;
				throw new Error(`UNEXPECTED_EXIT_${code}`);
			}) as never);
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

			await expect(
				createSessionManager(parseArgs(["--session", sessionId]), projectB, undefined, settingsManager, "json"),
			).rejects.toThrow("PROCESS_EXIT_1");
			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--fork"));

			await expect(
				createSessionManager(parseArgs(["--resume"]), projectB, undefined, settingsManager, "print"),
			).rejects.toThrow("PROCESS_EXIT_1");
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
			else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
		}
	});
});

describe("AgentSession invisible sanitization, appendUsage, maxTurns, and maxBudgetUsd", () => {
	async function createFakeSession(opts: { responses: AssistantMessage[]; maxBudgetUsd?: number; maxTurns?: number }) {
		const cwd = makeTmp("nycode-session-limits-");
		const agentDir = path.join(cwd, ".agent");
		fs.mkdirSync(agentDir, { recursive: true });
		const model: Model<"anthropic-messages"> = {
			id: "claude-test",
			name: "Claude Test",
			api: "anthropic-messages",
			provider: "anthropic",
			baseUrl: "https://example.invalid",
			reasoning: false,
			input: ["text"],
			cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
			contextWindow: 200_000,
			maxTokens: 4096,
		};
		let idx = 0;
		const seenPrompts: string[] = [];
		const agent = new Agent({
			initialState: { systemPrompt: "", model, thinkingLevel: "off", tools: [], messages: [] },
			streamFn: (_model, context) => {
				for (const msg of context.messages) {
					if (msg.role === "user") {
						const text =
							typeof msg.content === "string"
								? msg.content
								: msg.content.map((c) => (c.type === "text" ? c.text : "")).join("");
						seenPrompts.push(text);
					}
				}
				const stream = createAssistantMessageEventStream();
				const msg = opts.responses[Math.min(idx++, opts.responses.length - 1)];
				if (!msg) throw new Error("createFakeSession needs at least one response");
				queueMicrotask(() => {
					stream.push({ type: "done", reason: msg.stopReason === "toolUse" ? "toolUse" : "stop", message: msg });
				});
				return stream;
			},
		});
		const modelRuntime = await ModelRuntime.create({
			modelsPath: null,
			allowModelNetwork: false,
		});
		await modelRuntime.setRuntimeApiKey("anthropic", "test-key");
		const settingsManager = SettingsManager.inMemory();
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
		});
		await resourceLoader.reload();
		const session = new AgentSession({
			agent,
			sessionManager: SessionManager.inMemory(cwd),
			settingsManager,
			cwd,
			resourceLoader,
			modelRuntime,
			...(opts.maxBudgetUsd === undefined ? {} : { maxBudgetUsd: opts.maxBudgetUsd }),
			...(opts.maxTurns === undefined ? {} : { maxTurns: opts.maxTurns }),
		});
		await session.bindExtensions({ mode: "print" });
		return { session, seenPrompts, model };
	}

	const makeAssistant = (costTotal: number, toolCalls = false): AssistantMessage => ({
		role: "assistant",
		content: toolCalls
			? [{ type: "toolCall", id: `tc-${Math.random()}`, name: "ls", arguments: {} }]
			: [{ type: "text", text: "ok" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-test",
		usage: {
			input: 100,
			output: 50,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 150,
			cost: { input: 0, output: costTotal, cacheRead: 0, cacheWrite: 0, total: costTotal },
		},
		stopReason: toolCalls ? "toolUse" : "stop",
		timestamp: Date.now(),
	});

	it("strips invisible Unicode characters from user prompts and enforces maxBudgetUsd + NYCODE_MAX_BUDGET_USD", async () => {
		const { session, seenPrompts } = await createFakeSession({
			responses: [makeAssistant(0.02)],
			maxBudgetUsd: 0.015,
		});
		try {
			await expect(session.prompt("hello\u200B\u{E0001}world")).rejects.toThrow(/Budget limit reached/);
			expect(seenPrompts[0]).toBe("helloworld");
			expect(Number(process.env.NYCODE_MAX_BUDGET_USD)).toBe(0);
			expect(childNestingEnv().NYCODE_MAX_BUDGET_USD).toBe("0");
			expect(claimSpawns(1)).toContain("NYCODE_MAX_BUDGET_USD");
		} finally {
			session.dispose();
		}
	});

	it("enforces maxTurns on multi-turn tool loops and includes appendUsage in getSessionStats", async () => {
		const { session } = await createFakeSession({
			responses: [makeAssistant(0.001, true), makeAssistant(0.001, true), makeAssistant(0.001, false)],
			maxTurns: 2,
		});
		try {
			session.sessionManager.appendUsage("hook", "anthropic", "claude-test", {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0.005, cacheRead: 0, cacheWrite: 0, total: 0.005 },
			});
			await expect(session.prompt("run tools")).rejects.toThrow(/Maximum turns reached \(2\)/);
			const stats = session.getSessionStats();
			expect(stats.assistantMessages).toBe(2);
			expect(stats.cost).toBeCloseTo(0.007, 6);
		} finally {
			session.dispose();
		}
	});
});
