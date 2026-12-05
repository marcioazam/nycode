import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import { fauxAssistantMessage, normalizeContext } from "@nycode/ai";
import { getModel } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../src/core/agent-session/agent-session.ts";
import { AuthStorage } from "../../src/core/auth/auth-storage.ts";
import type { ExtensionError } from "../../src/core/extensions/types.ts";
import { RequestFingerprintTracker } from "../../src/core/prompt-cache/cache-stats.ts";
import type { Skill } from "../../src/core/prompts/skills.ts";
import { createSyntheticSourceInfo } from "../../src/core/resources/source-info.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../src/core/settings/settings-manager.ts";
import { createModelRegistry, getModelRuntime } from "../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../session-builders/session-builders.ts";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

describe("AgentSession skill expansion failures", () => {
	let dir: string;
	let harness: Harness | undefined;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-skill-errors-"));
	});
	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
		rmSync(dir, { recursive: true, force: true });
	});

	function skill(name: string, filePath: string): Skill {
		return {
			name,
			description: name,
			filePath,
			baseDir: dir,
			sourceInfo: createSyntheticSourceInfo(filePath, { source: "local", scope: "project", origin: "top-level" }),
			disableModelInvocation: false,
		};
	}

	it("reports an unreadable skill through the extension error channel and sends the token as typed", async () => {
		const missing = join(dir, "missing", "SKILL.md");
		const okPath = join(dir, "ok.md");
		mkdirSync(dir, { recursive: true });
		writeFileSync(okPath, "# Ok\n\nOk body.");
		harness = await createHarness({
			resourceLoader: {
				...createTestResourceLoader(),
				getSkills: () => ({ skills: [skill("gone", missing), skill("ok", okPath)], diagnostics: [] }),
			},
		});
		const errors: ExtensionError[] = [];
		await harness.session.bindExtensions({ onError: (error) => errors.push(error) });
		let sent = "";
		harness.setResponses([
			(context) => {
				const user = context.messages.find((message) => message.role === "user");
				sent = user ? getMessageText(user) : "";
				return fauxAssistantMessage("ok");
			},
		]);

		await harness.session.prompt("/skill:gone and /skill:ok please");

		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatchObject({ extensionPath: missing, event: "skill_expansion" });
		expect(errors[0]?.error).toMatch(/ENOENT/);
		// The readable skill still expands; the unreadable token stays as typed.
		expect(sent).toContain("Ok body.");
		expect(sent).toContain("/skill:gone");
		expect(sent).not.toContain("/skill:ok");
	});
});

describe("AgentSession.requestFingerprintPair", () => {
	let dir: string;
	const sessions: AgentSession[] = [];

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-fingerprint-pair-"));
	});
	afterEach(() => {
		while (sessions.length > 0) sessions.pop()?.dispose();
		rmSync(dir, { recursive: true, force: true });
	});

	async function build(requestFingerprints?: RequestFingerprintTracker): Promise<AgentSession> {
		const model = getModel("anthropic", "claude-haiku-4-5")!;
		const sessionManager = SessionManager.inMemory(dir);
		const modelRegistry = await createModelRegistry(AuthStorage.create(join(dir, "auth.json")), dir);
		const session = new AgentSession({
			agent: new Agent({
				initialState: { model, systemPrompt: "Test", tools: [], messages: [] },
				streamFn: () => {
					throw new Error("no request expected");
				},
			}),
			sessionManager,
			settingsManager: SettingsManager.create(dir, dir),
			cwd: dir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
			requestFingerprints,
		});
		sessions.push(session);
		return session;
	}

	it("is empty when the session has no tracker, and mirrors the tracker's last two requests otherwise", async () => {
		expect((await build()).requestFingerprintPair).toEqual({});

		const tracker = new RequestFingerprintTracker();
		const session = await build(tracker);
		expect(session.requestFingerprintPair).toEqual({});

		const user = (text: string) => ({ role: "user" as const, content: text, timestamp: 1 });
		tracker.record(normalizeContext({ systemPrompt: "s", messages: [user("a")] }));
		tracker.record(normalizeContext({ systemPrompt: "s2", messages: [user("a")] }));
		const pair = session.requestFingerprintPair;
		expect(pair).toBe(tracker.snapshot());
		expect(pair.previous).toBeDefined();
		expect(pair.current).toBeDefined();
		expect(pair.previous?.systemHash).not.toBe(pair.current?.systemHash);
	});
});
