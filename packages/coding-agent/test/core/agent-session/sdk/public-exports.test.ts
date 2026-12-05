import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import { getModel, streamSimple } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import * as sdkIndex from "../../../../src/index.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

describe("SDK public exports & AgentSession.getContextUsageBreakdown()", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-sdk-exports-"));
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("exports builtInExtensions, RPC v2 clients/pool/control plane, and SessionStore primitives from src/index.ts", () => {
		expect(Array.isArray(sdkIndex.builtInExtensions)).toBe(true);
		expect(sdkIndex.builtInExtensions.length).toBeGreaterThan(0);

		expect(typeof sdkIndex.WarmRpcClient).toBe("function");
		expect(typeof sdkIndex.startupRpcClient).toBe("function");
		expect(typeof sdkIndex.SpareRpcPool).toBe("function");
		expect(typeof sdkIndex.RpcControlPlane).toBe("function");

		expect(typeof sdkIndex.InMemorySessionStore).toBe("function");
		expect(typeof sdkIndex.LocalFileSessionStore).toBe("function");
		expect(typeof sdkIndex.TranscriptMirrorBatcher).toBe("function");
		expect(typeof sdkIndex.runSessionStoreConformance).toBe("function");
		expect(typeof sdkIndex.foldSessionSummary).toBe("function");
	});

	it("returns valid numeric category breakdown from AgentSession.getContextUsageBreakdown()", async () => {
		const model = getModel("anthropic", "claude-haiku-4-5")!;
		const sessionManager = sdkIndex.SessionManager.inMemory(tempDir);
		sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Please inspect the repository layout." }],
			timestamp: Date.now(),
		});
		sessionManager.appendMessage({
			role: "toolResult",
			toolCallId: "tc-1",
			toolName: "read",
			content: [{ type: "text", text: "README.md\nsrc/index.ts\npackage.json" }],
			isError: false,
			timestamp: Date.now(),
		});

		const agent = new Agent({
			getApiKey: () => "test-key",
			streamFn: streamSimple,
			initialState: {
				model,
				systemPrompt: "",
				tools: [],
				messages: sessionManager.buildSessionContext().messages,
			},
		});

		const authStorage = AuthStorage.inMemory({ anthropic: { type: "api_key", key: "test-key" } });
		const modelRegistry = await createInMemoryModelRegistry(authStorage);
		const settingsManager = sdkIndex.SettingsManager.inMemory();
		const baseLoader = createTestResourceLoader();
		const resourceLoader: sdkIndex.ResourceLoader = {
			...baseLoader,
			getAgentsFiles: () => ({
				agentsFiles: [{ path: join(tempDir, "AGENTS.md"), content: "Follow project coding rules." }],
			}),
			getSkills: () => ({
				skills: [
					{
						name: "demo-skill",
						description: "Demonstrate skill token counting",
						filePath: join(tempDir, "SKILL.md"),
						baseDir: tempDir,
						sourceInfo: sdkIndex.createSyntheticSourceInfo("<test:skill>", { source: "test" }),
						disableModelInvocation: false,
					},
				],
				diagnostics: [],
			}),
		};

		const session = new sdkIndex.AgentSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			resourceLoader,
			modelRuntime: getModelRuntime(modelRegistry),
		});

		try {
			const breakdown = session.getContextUsageBreakdown();
			expect(breakdown).toBeDefined();
			expect(breakdown!.maxTokens).toBe(model.contextWindow);
			expect(typeof breakdown!.totalTokens).toBe("number");
			expect(breakdown!.totalTokens!).toBeGreaterThan(0);
			expect(typeof breakdown!.percentage).toBe("number");
			expect(breakdown!.percentage!).toBeGreaterThanOrEqual(0);
			expect(breakdown!.categories.system).toBeGreaterThan(0);
			expect(breakdown!.categories.tools).toBeGreaterThan(0);
			expect(breakdown!.categories.projectContext).toBeGreaterThan(0);
			expect(breakdown!.categories.skills).toBeGreaterThan(0);
			expect(breakdown!.categories.messages).toBeGreaterThan(0);
			expect(breakdown!.categories.toolResults).toBeGreaterThan(0);
			expect(typeof breakdown!.autoCompactEnabled).toBe("boolean");
			if (breakdown!.autoCompactEnabled) {
				expect(typeof breakdown!.autoCompactThreshold).toBe("number");
				expect(breakdown!.autoCompactThreshold!).toBeGreaterThan(0);
			}
		} finally {
			session.dispose();
		}
	});
});
