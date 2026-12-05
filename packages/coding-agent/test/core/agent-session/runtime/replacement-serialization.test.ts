import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fauxAssistantMessage, registerFauxProvider } from "@nycode/ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionRuntime,
	createAgentSessionServices,
} from "../../../../src/core/agent-session/agent-session-runtime.ts";
import { createAgentSessionFromServices } from "../../../../src/core/agent-session/sdk.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import type { ExtensionAPI } from "../../../../src/index.ts";

// s06-suspect-2-F: overlapping session switches tear the same session down twice and apply
// their runtimes in completion order, so the older replacement can win over the newer one.
describe("AgentSessionRuntime replacement serialization", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()?.();
		}
	});

	function createTempDir(name: string): string {
		const dir = join(tmpdir(), `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(dir, { recursive: true });
		cleanups.push(() => {
			if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
		});
		return dir;
	}

	function createSessionFile(dir: string, text: string): string {
		const manager = SessionManager.create(dir);
		manager.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
		const file = manager.getSessionFile();
		if (!file) throw new Error("session file missing");
		return file;
	}

	async function createRuntimeForTest(options?: {
		beforeCreateRuntime?: (cwd: string) => Promise<void>;
		afterCreateRuntime?: (cwd: string) => void;
	}) {
		const tempDir = createTempDir("nycode-runtime-serialization");
		const faux = registerFauxProvider({ models: [{ id: "faux-1", reasoning: false }] });
		faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

		const authStorage = AuthStorage.inMemory();
		await authStorage.modify(faux.getModel().provider, async () => ({ type: "api_key", key: "faux-key" }));

		const runtimeOptions = {
			agentDir: tempDir,
			authStorage,
			model: faux.getModel(),
			resourceLoaderOptions: {
				extensionFactories: [
					(nycode: ExtensionAPI) => {
						nycode.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((registeredModel) => ({
								id: registeredModel.id,
								name: registeredModel.name,
								api: registeredModel.api,
								reasoning: registeredModel.reasoning,
								input: registeredModel.input,
								cost: registeredModel.cost,
								contextWindow: registeredModel.contextWindow,
								maxTokens: registeredModel.maxTokens,
							})),
						});
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
			await options?.beforeCreateRuntime?.(cwd);
			const services = await createAgentSessionServices({
				...runtimeOptions,
				cwd,
			});
			const result = {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
					model: runtimeOptions.model,
				})),
				services,
				diagnostics: services.diagnostics,
			};
			options?.afterCreateRuntime?.(cwd);
			return result;
		};
		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd: tempDir,
			agentDir: tempDir,
			sessionManager: SessionManager.create(tempDir),
		});
		await runtime.session.bindExtensions({});

		cleanups.push(async () => {
			await runtime.dispose();
			faux.unregister();
		});

		return { runtime, faux, tempDir };
	}

	it("serializes overlapping switches so the newer replacement wins", async () => {
		const xDir = createTempDir("nycode-serialization-x");
		const yDir = createTempDir("nycode-serialization-y");
		const xFile = createSessionFile(xDir, "x session");
		const yFile = createSessionFile(yDir, "y session");

		const events: string[] = [];
		const gates = new Map<string, () => void>();
		const createGate = (key: string): Promise<void> => {
			let resolveGate!: () => void;
			const promise = new Promise<void>((resolvePromise) => {
				resolveGate = resolvePromise;
			});
			gates.set(key, resolveGate);
			return promise;
		};
		const xGate = createGate("x");
		const yGate = createGate("y");

		// Basename match: the session cwd may be realpath-normalized on some platforms.
		const isX = (cwd: string) => basename(cwd).startsWith("nycode-serialization-x-");
		const isY = (cwd: string) => basename(cwd).startsWith("nycode-serialization-y-");
		const { runtime } = await createRuntimeForTest({
			beforeCreateRuntime: async (cwd) => {
				if (isX(cwd)) {
					events.push("create:start:x");
					await xGate;
				} else if (isY(cwd)) {
					events.push("create:start:y");
					await yGate;
				}
			},
			afterCreateRuntime: (cwd) => {
				if (isX(cwd)) events.push("create:end:x");
				if (isY(cwd)) events.push("create:end:y");
			},
		});
		runtime.setBeforeSessionInvalidate(() => events.push("invalidate"));
		runtime.setRebindSession(async () => {
			events.push("rebind");
		});

		const switchA = runtime.switchSession(xFile);
		await vi.waitFor(() => {
			expect(events).toContain("create:start:x");
		});
		const switchB = runtime.switchSession(yFile);
		// Let switch B run as far as it can: it must wait for switch A instead of tearing down again.
		await new Promise((resolve) => setTimeout(resolve, 25));
		// Complete the newer creation first: without serialization the older switch applies last and wins.
		gates.get("y")?.();
		gates.get("x")?.();
		await Promise.all([switchA, switchB]);

		expect(events).toEqual([
			"invalidate",
			"create:start:x",
			"create:end:x",
			"rebind",
			"invalidate",
			"create:start:y",
			"create:end:y",
			"rebind",
		]);
		expect(runtime.session.sessionFile).toBe(yFile);
	});

	it("runs a replacement queued behind a failed one", async () => {
		const { runtime, tempDir } = await createRuntimeForTest();
		const xDir = createTempDir("nycode-serialization-guard-x");
		const xFile = createSessionFile(xDir, "x session");

		const goneDir = join(tempDir, "renamed-away");
		const missingCwdFile = join(tempDir, "missing-cwd-session.jsonl");
		writeFileSync(
			missingCwdFile,
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "orphan",
				timestamp: new Date().toISOString(),
				cwd: goneDir,
			})}\n`,
		);

		await expect(runtime.switchSession(missingCwdFile)).rejects.toThrow();

		const result = await runtime.switchSession(xFile);
		expect(result.cancelled).toBe(false);
		expect(runtime.session.sessionFile).toBe(xFile);
	});
});
