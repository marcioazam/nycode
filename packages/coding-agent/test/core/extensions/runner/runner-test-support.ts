/**
 * Tests for ExtensionRunner - conflict detection, error handling, tool wrapping.
 */
//
// The temporary extensions dir, session manager and model registry (set before and removed after each test) and extension writers shared by the ExtensionRunner tests of this directory.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import type {
	ExtensionActions,
	ExtensionContextActions,
	ProviderConfig,
} from "../../../../src/core/extensions/types.ts";
import { KeybindingsManager } from "../../../../src/core/keybindings/keybindings.ts";
import type { ModelRegistry } from "../../../../src/core/models/model-registry.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { createInMemoryModelRegistry } from "../../../session-builders/in-memory-model-registry.ts";

export let tempDir: string;

export let extensionsDir: string;

export let sessionManager: SessionManager;

export let modelRegistry: ModelRegistry;

export const defaultKeybindings = new KeybindingsManager().getEffectiveConfig();

beforeEach(async () => {
	tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-runner-test-"));
	extensionsDir = path.join(tempDir, "extensions");
	fs.mkdirSync(extensionsDir);
	sessionManager = SessionManager.inMemory();
	modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
});

afterEach(() => {
	fs.rmSync(tempDir, { recursive: true, force: true });
});

export const providerModelConfig: ProviderConfig = {
	baseUrl: "https://provider.test/v1",
	apiKey: "provider-test-key",
	api: "openai-completions",
	models: [
		{
			id: "instant-model",
			name: "Instant Model",
			reasoning: false,
			input: ["text"],
			cost: {
				input: 1,
				output: 2,
				cacheRead: 0.1,
				cacheWrite: 1.25,
				tiers: [
					{
						inputTokensAbove: 272000,
						input: 2,
						output: 3,
						cacheRead: 0.2,
						cacheWrite: 2.5,
					},
				],
			},
			contextWindow: 128000,
			maxTokens: 4096,
		},
	],
};

export const extensionActions: ExtensionActions = {
	sendMessage: () => {},
	sendUserMessage: () => {},
	appendEntry: () => {},
	appendUsage: () => {},
	setSessionName: () => {},
	getSessionName: () => undefined,
	setLabel: () => {},
	getActiveTools: () => [],
	getAllTools: () => [],
	getSettings: () => ({}),
	setActiveTools: () => {},
	refreshTools: () => {},
	getCommands: () => [],
	setModel: async () => false,
	getThinkingLevel: () => "off",
	setThinkingLevel: () => {},
};

export const extensionContextActions: ExtensionContextActions = {
	getModel: () => undefined,
	isIdle: () => true,
	isProjectTrusted: () => true,
	getSignal: () => undefined,
	abort: () => {},
	hasPendingMessages: () => false,
	shutdown: () => {},
	getContextUsage: () => undefined,
	compact: () => {},
	getSystemPrompt: () => "",
	getScopedModels: () => [],
};
