// Shared fixture of the RPC tests that drive `runRpcMode` through its line handler (the test file mocks the I/O).
// A real AgentSession runs on a scripted stream function that counts provider calls: no provider, key or network.

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import { type AssistantMessage, createAssistantMessageEventStream, getModel } from "@nycode/ai/compat";
import { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import type { AgentSessionRuntime } from "../../../../src/core/agent-session/agent-session-runtime.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import type { LoadExtensionsResult } from "../../../../src/core/extensions/index.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

function assistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

export interface RpcHarness {
	runtimeHost: AgentSessionRuntime;
	/** Provider calls so far. */
	providerCalls: () => number;
	/** Stores the test API key, so a prompt that failed its preflight can be sent again. */
	grantAuth: () => Promise<void>;
	cleanup: () => Promise<void>;
}

export async function createRpcHarness(options: {
	withAuth: boolean;
	responseDelayMs: number;
	extensionsResult?: LoadExtensionsResult;
}): Promise<RpcHarness> {
	const tempDir = join(tmpdir(), `nycode-rpc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });
	const model = getModel("anthropic", "claude-haiku-4-5");
	if (!model) throw new Error("Test model not found");

	let calls = 0;
	const agent = new Agent({
		getApiKey: () => "test-key",
		initialState: { model, systemPrompt: "Test", tools: [] },
		streamFn: () => {
			calls++;
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({ type: "start", partial: assistantMessage("") });
				setTimeout(
					() => stream.push({ type: "done", reason: "stop", message: assistantMessage("done") }),
					options.responseDelayMs,
				);
			});
			return stream;
		},
	});

	const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
	const modelRegistry = await createInMemoryModelRegistry(authStorage);
	const grantAuth = async () => {
		await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
	};
	if (options.withAuth) await grantAuth();

	const session = new AgentSession({
		agent,
		sessionManager: SessionManager.inMemory(),
		settingsManager: SettingsManager.create(tempDir, tempDir),
		cwd: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader: createTestResourceLoader({ extensionsResult: options.extensionsResult }),
	});

	const runtimeHost = {
		session,
		newSession: async () => ({ cancelled: true }),
		switchSession: async () => ({ cancelled: true }),
		fork: async () => ({ cancelled: true, selectedText: "" }),
		dispose: async () => {},
		setRebindSession: () => {},
	} as unknown as AgentSessionRuntime;

	return {
		runtimeHost,
		providerCalls: () => calls,
		grantAuth,
		cleanup: async () => {
			try {
				await session.abort();
			} catch {
				// ignore test cleanup failures
			}
			session.dispose();
			if (existsSync(tempDir)) rmSync(tempDir, { recursive: true });
		},
	};
}
