import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, registerFauxProvider } from "@nycode/ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import {
	AgentSessionRuntime,
	type AgentSessionServices,
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionRuntime,
	createAgentSessionServices,
} from "../../../../src/core/agent-session/agent-session-runtime.ts";
import { createAgentSessionFromServices } from "../../../../src/core/agent-session/sdk.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import { MissingSessionCwdError } from "../../../../src/core/session/session-cwd.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import type { ExtensionAPI } from "../../../../src/index.ts";

describe("AgentSessionRuntime hardening (S01R0-002, S01R0-003)", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()?.();
		}
	});

	function createTempDir(prefix: string): string {
		const dir = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(dir, { recursive: true });
		cleanups.push(() => {
			if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
		});
		return dir;
	}

	async function createRealRuntime() {
		const tempDir = createTempDir("nycode-runtime-hardening");
		const faux = registerFauxProvider({ models: [{ id: "faux-1", reasoning: false }] });
		faux.setResponses([fauxAssistantMessage("ok")]);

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
			const services = await createAgentSessionServices({
				...runtimeOptions,
				cwd,
			});
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
					model: runtimeOptions.model,
				})),
				services,
				diagnostics: services.diagnostics,
			};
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

		return { runtime, tempDir };
	}

	// S01R0-002: overlapping newSession() calls must serialize rather than aborting/disposing
	// the original session twice or leaking the losing created runtime.
	it("serializes overlapping newSession calls without double-disposing or leaking runtimes (S01R0-002)", async () => {
		const cwd = createTempDir("nycode-s01r0-002");
		const aborts: string[] = [];
		const disposed: string[] = [];

		function makeStubSession(label: string, sessionManager: SessionManager): AgentSession {
			return {
				sessionFile: sessionManager.getSessionFile(),
				sessionManager,
				extensionRunner: {
					hasHandlers: () => false,
					emit: async () => undefined,
				},
				abort: async () => {
					aborts.push(label);
				},
				dispose: () => {
					disposed.push(label);
				},
				refreshContext: () => {},
				createReplacedSessionContext: () => ({}),
			} as unknown as AgentSession;
		}

		const stubServices = {
			cwd,
			agentDir: cwd,
			modelRuntime: { settleCredentialWrites: async () => {} },
		} as unknown as AgentSessionServices;

		const created: string[] = [];
		let releaseFirstCreate!: () => void;
		const firstCreateGate = new Promise<void>((resolve) => {
			releaseFirstCreate = resolve;
		});

		const createRuntime: CreateAgentSessionRuntimeFactory = async ({ sessionManager }) => {
			const index = created.length + 1;
			const label = `replacement-${index}`;
			created.push(label);
			if (index === 1) {
				await firstCreateGate;
			}
			return {
				session: makeStubSession(label, sessionManager),
				services: stubServices,
				diagnostics: [],
				extensionsResult: { extensions: [], errors: [], runtime: {} },
			} as unknown as Awaited<ReturnType<CreateAgentSessionRuntimeFactory>>;
		};

		const originalSession = makeStubSession("original", SessionManager.inMemory(cwd));
		const runtime = new AgentSessionRuntime(originalSession, stubServices, createRuntime);

		const call1 = runtime.newSession();
		await vi.waitFor(() => {
			expect(created).toEqual(["replacement-1"]);
		});

		const call2 = runtime.newSession();
		await new Promise((resolve) => setTimeout(resolve, 20));
		// Second replacement must not have torn down original or started creating yet.
		expect(aborts).toEqual(["original"]);
		expect(disposed).toEqual(["original"]);
		expect(created).toEqual(["replacement-1"]);

		releaseFirstCreate();
		const [res1, res2] = await Promise.all([call1, call2]);

		expect(res1).toEqual({ cancelled: false });
		expect(res2).toEqual({ cancelled: false });
		// Original disposed exactly once; replacement-1 disposed cleanly before replacement-2 applied.
		expect(aborts).toEqual(["original", "replacement-1"]);
		expect(disposed).toEqual(["original", "replacement-1"]);
		expect(created).toEqual(["replacement-1", "replacement-2"]);
		expect(runtime.session).not.toBe(originalSession);
	});

	// S01R0-003: importing a malformed non-empty JSONL file must clean up the copied file
	// in the session directory when SessionManager.open() rejects it.
	it("removes the copied file when importFromJsonl fails on a malformed JSONL file (S01R0-003)", async () => {
		const { runtime, tempDir } = await createRealRuntime();
		const sessionDir = runtime.session.sessionManager.getSessionDir();
		const importDir = join(tempDir, "import");
		mkdirSync(importDir, { recursive: true });
		const malformedPath = join(importDir, "bad-session.jsonl");
		writeFileSync(malformedPath, "{not valid json\n");

		const beforeFiles = existsSync(sessionDir) ? readdirSync(sessionDir) : [];

		await expect(runtime.importFromJsonl(malformedPath)).rejects.toThrow();

		// No copied stray file in sessionDir, while the external source file remains untouched.
		expect(existsSync(join(sessionDir, "bad-session.jsonl"))).toBe(false);
		const afterFiles = existsSync(sessionDir) ? readdirSync(sessionDir) : [];
		expect(afterFiles).toEqual(beforeFiles);
		expect(existsSync(malformedPath)).toBe(true);
	});

	it("preserves an already-stored malformed file in sessionDir on failed import (S01R0-003)", async () => {
		const { runtime } = await createRealRuntime();
		const sessionDir = runtime.session.sessionManager.getSessionDir();
		mkdirSync(sessionDir, { recursive: true });
		const storedMalformedPath = join(sessionDir, "already-here.jsonl");
		writeFileSync(storedMalformedPath, "{not valid json\n");

		await expect(runtime.importFromJsonl(storedMalformedPath)).rejects.toThrow();
		expect(existsSync(storedMalformedPath)).toBe(true);
	});

	it("still removes the copied file when importFromJsonl fails on a missing session cwd (S01R0-003)", async () => {
		const { runtime, tempDir } = await createRealRuntime();
		const sessionDir = runtime.session.sessionManager.getSessionDir();
		const importDir = join(tempDir, "import-missing-cwd");
		mkdirSync(importDir, { recursive: true });
		const orphanPath = join(importDir, "orphan.jsonl");
		writeFileSync(
			orphanPath,
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "orphan-s01r0-003",
				timestamp: new Date().toISOString(),
				cwd: join(tempDir, "gone-dir"),
			})}\n`,
		);

		await expect(runtime.importFromJsonl(orphanPath)).rejects.toBeInstanceOf(MissingSessionCwdError);
		expect(existsSync(join(sessionDir, "orphan.jsonl"))).toBe(false);
	});

	// U01-AS-03: the session manager prepared for a replacement holds the target's write lock; when the factory
	// fails after the old session was torn down, nothing else would ever release it.
	it("disposes the replacement session manager when the runtime factory fails (U01-AS-03)", async () => {
		const cwd = createTempDir("nycode-u01-as-03");
		const stubSession = {
			sessionFile: undefined,
			sessionManager: SessionManager.inMemory(cwd),
			extensionRunner: { hasHandlers: () => false, emit: async () => undefined },
			abort: async () => {},
			dispose: () => {},
		} as unknown as AgentSession;
		const stubServices = { cwd, agentDir: cwd } as unknown as AgentSessionServices;
		const offered: SessionManager[] = [];
		const createRuntime: CreateAgentSessionRuntimeFactory = async ({ sessionManager }) => {
			offered.push(sessionManager);
			throw new Error("factory failed");
		};
		const runtime = new AgentSessionRuntime(stubSession, stubServices, createRuntime);
		const disposeSpy = vi.spyOn(SessionManager.prototype, "dispose");
		cleanups.push(() => disposeSpy.mockRestore());

		await expect(runtime.newSession()).rejects.toThrow("factory failed");

		expect(offered).toHaveLength(1);
		expect(disposeSpy).toHaveBeenCalledTimes(1);
		expect(disposeSpy.mock.contexts[0]).toBe(offered[0]);
	});
});
