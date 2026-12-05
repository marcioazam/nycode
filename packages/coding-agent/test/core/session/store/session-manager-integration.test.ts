import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../../../../src/core/agent-session/agent-session-types.ts";
import { createAgentSession } from "../../../../src/core/agent-session/sdk.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { InMemorySessionStore } from "../../../../src/core/session/store/memory-store.ts";
import { TranscriptMirrorBatcher } from "../../../../src/core/session/store/mirror-batcher.ts";
import type { SessionKey, SessionStore, SessionStoreEntry } from "../../../../src/core/session/store/types.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { toJsonEvent } from "../../../../src/modes/json-event.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

describe("SessionManager SessionStore integration & PR linking", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-sm-store-"));
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("round-trips transcript entries through attachMirrorBatcher, flushMirror, and openFromStore without duplication", async () => {
		const store = new InMemorySessionStore();
		const batcher = new TranscriptMirrorBatcher({ store, flushMode: "batched" });
		const sm = SessionManager.inMemory(tempDir);
		const key: SessionKey = { projectKey: tempDir, sessionId: sm.getSessionId() };

		sm.attachMirrorBatcher(batcher, key);
		sm.appendModelChange("anthropic", "claude-sonnet-4-5");
		sm.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Hello external store" }],
			timestamp: 1_764_460_800_000,
		});
		sm.appendSessionInfo("Mirrored Session");

		await sm.flushMirror();

		const stored = await store.load(key);
		expect(stored).not.toBeNull();
		expect(stored![0]?.type).toBe("session");
		expect(stored!.length).toBe(4); // header + model_change + message + session_info

		// Re-open from store with a mirror batcher and append one more entry; pre-existing entries must not duplicate.
		const resumedBatcher = new TranscriptMirrorBatcher({ store, flushMode: "eager" });
		const reopened = await SessionManager.openFromStore(store, key, {
			mirrorBatcher: resumedBatcher,
		});
		expect(reopened.getSessionId()).toBe(key.sessionId);
		expect(reopened.getCwd()).toBe(tempDir);
		expect(reopened.getSessionName()).toBe("Mirrored Session");
		expect(reopened.getEntries()).toHaveLength(3);

		reopened.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Follow-up after resume" }],
			timestamp: 1_764_460_900_000,
		});
		await reopened.flushMirror();

		const afterResume = await store.load(key);
		expect(afterResume).toHaveLength(5);
	});

	it("lists sessions via listFromStore using listSessionSummaries fast-path and listSessions fallback", async () => {
		const store = new InMemorySessionStore();
		const s1 = SessionManager.inMemory(tempDir);
		const k1: SessionKey = { projectKey: "proj-list", sessionId: s1.getSessionId() };
		s1.attachMirrorBatcher(new TranscriptMirrorBatcher({ store, flushMode: "eager" }), k1);
		s1.appendMessage({
			role: "user",
			content: [{ type: "text", text: "First session prompt" }],
			timestamp: 1_764_460_800_000,
		});
		await s1.flushMirror();

		const s2 = SessionManager.inMemory(tempDir);
		const k2: SessionKey = { projectKey: "proj-list", sessionId: s2.getSessionId() };
		s2.attachMirrorBatcher(new TranscriptMirrorBatcher({ store, flushMode: "eager" }), k2);
		s2.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Second session prompt" }],
			timestamp: 1_764_460_900_000,
		});
		s2.appendSessionInfo("Named Second");
		await s2.flushMirror();

		// Fast path (listSessionSummaries implemented)
		const fastSummaries = await SessionManager.listFromStore(store, "proj-list");
		expect(fastSummaries).toHaveLength(2);
		const byId = new Map(fastSummaries.map((r) => [r.sessionId, r]));
		expect(byId.get(k1.sessionId)?.data.firstMessage).toBe("First session prompt");
		expect(byId.get(k2.sessionId)?.data.name).toBe("Named Second");

		// Fallback path (store implements listSessions + load, but NOT listSessionSummaries)
		const fallbackStore: SessionStore = {
			append: (k, entries) => store.append(k, entries),
			load: (k) => store.load(k),
			listSessions: (projectKey) => store.listSessions(projectKey),
		};
		const fallbackSummaries = await SessionManager.listFromStore(fallbackStore, "proj-list");
		expect(fallbackSummaries).toHaveLength(2);
		const fallbackById = new Map(fallbackSummaries.map((r) => [r.sessionId, r]));
		expect(fallbackById.get(k1.sessionId)?.data.firstMessage).toBe("First session prompt");
		expect(fallbackById.get(k2.sessionId)?.data.name).toBe("Named Second");
	});

	it("emits session_writes_lost on AgentSession when SessionStore mirroring fails and serializes cleanly via toJsonEvent", async () => {
		const failingStore: SessionStore = {
			async append(_key: SessionKey, _entries: readonly SessionStoreEntry[]): Promise<void> {
				throw new Error("storage backend unavailable");
			},
			async load(): Promise<SessionStoreEntry[] | null> {
				return null;
			},
		};

		const model = getModel("anthropic", "claude-haiku-4-5")!;
		const authStorage = AuthStorage.inMemory({ anthropic: { type: "api_key", key: "test-key" } });
		const modelRegistry = await createInMemoryModelRegistry(authStorage);

		// First verify createAgentSession wires sessionStore + sessionStoreFlush and flushes on dispose
		const memoryStore = new InMemorySessionStore();
		const okResult = await createAgentSession({
			cwd: tempDir,
			model,
			modelRuntime: getModelRuntime(modelRegistry),
			settingsManager: SettingsManager.inMemory(),
			resourceLoader: createTestResourceLoader(),
			sessionManager: SessionManager.inMemory(tempDir),
			sessionStore: memoryStore,
			sessionStoreFlush: "batched",
		});
		const okKey: SessionKey = { projectKey: tempDir, sessionId: okResult.session.sessionId };
		okResult.session.dispose();
		await okResult.session.sessionManager.flushMirror();
		const mirrored = await memoryStore.load(okKey);
		expect(mirrored).not.toBeNull();
		expect(mirrored![0]?.type).toBe("session");

		// Now verify session_writes_lost propagation on a failing mirror batcher (zero-delay retries)
		const sessionManager = SessionManager.inMemory(tempDir);
		const failingKey: SessionKey = { projectKey: tempDir, sessionId: sessionManager.getSessionId() };
		const failingBatcher = new TranscriptMirrorBatcher({
			store: failingStore,
			flushMode: "eager",
			maxAttempts: 2,
			retryDelaysMs: [0],
			sleep: async () => {},
			onWritesLost: (event) => sessionManager.notifyWritesLost(event),
		});
		sessionManager.attachMirrorBatcher(failingBatcher, failingKey);

		const { session } = await createAgentSession({
			cwd: tempDir,
			model,
			modelRuntime: getModelRuntime(modelRegistry),
			settingsManager: SettingsManager.inMemory(),
			resourceLoader: createTestResourceLoader(),
			sessionManager,
		});

		const received: AgentSessionEvent[] = [];
		session.subscribe((ev) => received.push(ev));

		try {
			sessionManager.appendMessage({
				role: "user",
				content: [{ type: "text", text: "trigger write loss" }],
				timestamp: Date.now(),
			});
			await sessionManager.flushMirror();

			const lostEvent = received.find((ev) => ev.type === "session_writes_lost");
			expect(lostEvent).toBeDefined();
			expect(lostEvent).toMatchObject({
				type: "session_writes_lost",
				key: failingKey,
				error: "storage backend unavailable",
			});
			if (lostEvent?.type === "session_writes_lost") {
				expect(lostEvent.droppedCount).toBeGreaterThanOrEqual(1);
				const serialized = JSON.parse(JSON.stringify(toJsonEvent(lostEvent)));
				expect(serialized).toEqual(lostEvent);
			}
		} finally {
			session.dispose();
		}
	});

	it("links PR refs via header or appendPrRef and filters sessions with SessionManager.findSessionsByPr", async () => {
		const sessionDir = join(tempDir, "sessions");
		mkdirSync(sessionDir, { recursive: true });

		// Session 1: linked via appendPrRef (also verifies name is preserved)
		const sm1 = SessionManager.create(tempDir, sessionDir);
		sm1.appendSessionInfo("Work on PR 42");
		sm1.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Implementing PR 42" }],
			timestamp: Date.now(),
		});
		sm1.appendPrRef({
			provider: "github",
			owner: "acme",
			repo: "nycode",
			number: 42,
			url: "https://github.com/acme/nycode/pull/42",
			branch: "feat/spine-integration",
		});
		expect(sm1.getSessionName()).toBe("Work on PR 42");
		expect(sm1.getPrRef()?.number).toBe(42);

		// Session 2: linked via header prRef
		const sm2 = SessionManager.create(tempDir, sessionDir, {
			prRef: {
				provider: "gitlab",
				owner: "team",
				repo: "app",
				number: 19,
				url: "https://gitlab.com/team/app/-/merge_requests/19",
				branch: "fix/gitlab-ci",
			},
		});
		sm2.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Fixing MR 19" }],
			timestamp: Date.now() + 1000,
		});

		// Session 3: unlinked
		const sm3 = SessionManager.create(tempDir, sessionDir);
		sm3.appendMessage({
			role: "user",
			content: [{ type: "text", text: "Unrelated local session" }],
			timestamp: Date.now() + 2000,
		});

		const byNumber = await SessionManager.findSessionsByPr(42, tempDir, sessionDir);
		expect(byNumber.map((s) => s.id)).toEqual([sm1.getSessionId()]);
		expect(byNumber[0]?.name).toBe("Work on PR 42");
		expect(byNumber[0]?.prRef?.url).toBe("https://github.com/acme/nycode/pull/42");

		const byUrl = await SessionManager.findSessionsByPr(
			"https://gitlab.com/team/app/-/merge_requests/19",
			tempDir,
			sessionDir,
		);
		expect(byUrl.map((s) => s.id)).toEqual([sm2.getSessionId()]);

		const byBranch = await SessionManager.findSessionsByPr("feat/spine-integration", undefined, sessionDir);
		expect(byBranch.map((s) => s.id)).toEqual([sm1.getSessionId()]);

		const missing = await SessionManager.findSessionsByPr(999, tempDir, sessionDir);
		expect(missing).toEqual([]);
	});
});
