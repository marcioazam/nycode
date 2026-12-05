import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../../../src/config.ts";
import { createAgentSession } from "../../../../../src/core/agent-session/sdk.ts";
import { formatNoModelsAvailableMessage } from "../../../../../src/core/auth/auth-guidance.ts";
import { SessionManager } from "../../../../../src/core/session/session-manager.ts";

const cliPath = resolve(__dirname, "../../../../../src/cli.ts");
// --import takes a module specifier, not a filesystem path.
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../../../../src/experimental/source-resolver.ts")).href;
const MESSAGE = "Model gone/missing-model is no longer available; choose one with /model";
const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "nycode-retired-model-"));
	tempDirs.push(dir);
	return dir;
}

/** Adds a user message and an assistant reply from a model that is not in the registry. */
function seedRetiredModelSession(sessionManager: SessionManager): void {
	sessionManager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
	sessionManager.appendMessage({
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
}

/** A model the registry does have, so a silent fallback would have somewhere to go. */
function writeAgentDir(agentDir: string): void {
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "models.json"),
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
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ defaultProvider: "fake", defaultModel: "fake-model" }),
	);
}

describe("resuming a session whose model is no longer available (K07 item 2)", () => {
	it("opens without a model, warns, and refuses to send instead of falling back", async () => {
		const root = tempDir();
		const agentDir = join(root, "agent");
		writeAgentDir(agentDir);
		const sessionManager = SessionManager.inMemory();
		seedRetiredModelSession(sessionManager);

		const { session, modelFallbackMessage } = await createAgentSession({ cwd: root, agentDir, sessionManager });

		expect(session.model).toBeUndefined();
		expect(modelFallbackMessage).toBe(MESSAGE);
		const error = await session.prompt("again").then(
			() => undefined,
			(e: Error) => e,
		);
		expect(error?.message).toMatch(/No model selected/);
		// A provider is configured: point at /model, not /login.
		expect(error?.message).toContain("/model");
		expect(error?.message).not.toContain("/login");
		session.dispose();
	});

	it("side questions and manual compaction also refuse with /model guidance", async () => {
		const root = tempDir();
		const agentDir = join(root, "agent");
		writeAgentDir(agentDir);
		const sessionManager = SessionManager.inMemory();
		seedRetiredModelSession(sessionManager);

		const { session } = await createAgentSession({ cwd: root, agentDir, sessionManager });
		expect(session.model).toBeUndefined();

		const sideQuestion = await session.completeSideQuestion("what now?").then(
			() => undefined,
			(e: Error) => e,
		);
		expect(sideQuestion?.message).toMatch(/No model selected/);
		expect(sideQuestion?.message).toContain("/model");

		const compaction = await session.compact().then(
			() => undefined,
			(e: Error) => e,
		);
		expect(compaction?.message).toMatch(/No model selected/);
		expect(compaction?.message).toContain("/model");
		session.dispose();
	});

	it("print mode writes the message to stderr and exits 1", async () => {
		const root = tempDir();
		const agentDir = join(root, "agent");
		const projectDir = join(root, "project");
		const sessionDir = join(root, "sessions");
		writeAgentDir(agentDir);
		mkdirSync(projectDir, { recursive: true });
		const manager = SessionManager.create(projectDir, sessionDir);
		seedRetiredModelSession(manager);
		const sessionFile = manager.getSessionFile();
		if (!sessionFile) throw new Error("session was not persisted");
		manager.dispose();

		const child = spawn(
			process.execPath,
			["--import", sourceResolverUrl, cliPath, "--session", sessionFile, "-p", "hi"],
			{
				cwd: projectDir,
				env: { ...process.env, [ENV_AGENT_DIR]: agentDir, NYCODE_OFFLINE: "1" },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		const code = await new Promise<number | null>((resolvePromise, reject) => {
			child.on("error", reject);
			child.on("close", resolvePromise);
		});

		expect(stderr).toContain(MESSAGE);
		// The retired-model message replaces the generic login guidance; it must not print both.
		expect(stderr).not.toContain(formatNoModelsAvailableMessage());
		expect(code).toBe(1);
	}, 60_000);
});
