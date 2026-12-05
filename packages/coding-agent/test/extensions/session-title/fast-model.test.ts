import type { Api, AssistantMessage, Model, Usage } from "@nycode/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import { setCompleteBackend } from "../../../src/extensions/_shared/model/model-complete.ts";
import { paraEnv } from "../../../src/extensions/_shared/model/model-lock-policy.ts";
import sessionTitleExtension from "../../../src/extensions/session-title/index.ts";

const USAGE: Usage = {
	input: 40,
	output: 8,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 48,
	cost: { input: 0.00004, output: 0.00004, cacheRead: 0, cacheWrite: 0, total: 0.00008 },
};

function makeModel(provider: string, id: string): Model<Api> {
	return {
		provider,
		id,
		name: id,
		api: "anthropic-messages",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 4096,
	} as unknown as Model<Api>;
}

const ENV_KEYS = ["CLAUDE_CODE_DISABLE_TERMINAL_TITLE", "NYCODE_SUBAGENT", "NYCODE_MODEL_LOCK"] as const;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
	savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
	for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
	setCompleteBackend(null);
	for (const k of ENV_KEYS) {
		const v = savedEnv[k];
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
});

describe("session-title fast model and headless guard", () => {
	it("skips titling when hasUI is false without calling any model", async () => {
		const calls: string[] = [];
		setCompleteBackend(async (model) => {
			calls.push(model.id);
			return {
				role: "assistant",
				content: [{ type: "text", text: "Should Not Run" }],
				api: "anthropic-messages",
				provider: model.provider,
				model: model.id,
				usage: USAGE,
				stopReason: "stop",
				timestamp: Date.now(),
			} as AssistantMessage;
		});

		const handlers = new Map<string, (e: unknown, ctx: ExtensionContext) => Promise<void>>();
		const setSessionName = vi.fn();
		const appendUsage = vi.fn();
		sessionTitleExtension({
			on: (name: string, fn: (e: unknown, ctx: ExtensionContext) => Promise<void>) => handlers.set(name, fn),
			getSessionName: () => undefined,
			setSessionName,
			appendUsage,
		} as unknown as ExtensionAPI);

		const sonnet = makeModel("anthropic", "claude-sonnet-4-6");
		const haiku = makeModel("anthropic", "claude-haiku-4-5");
		await handlers.get("agent_settled")?.({}, {
			hasUI: false,
			model: sonnet,
			modelRegistry: { getAvailable: () => [sonnet, haiku] },
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: "Fix bug" } }] },
		} as unknown as ExtensionContext);

		expect(calls).toEqual([]);
		expect(setSessionName).not.toHaveBeenCalled();
		expect(appendUsage).not.toHaveBeenCalled();
	});

	it("selects Haiku over Sonnet even when Sonnet precedes Haiku in getAvailable(), and records usage", async () => {
		const calledModels: string[] = [];
		setCompleteBackend(async (model) => {
			calledModels.push(`${model.provider}/${model.id}`);
			return {
				role: "assistant",
				content: [{ type: "text", text: "Fix Parser Bug" }],
				api: "anthropic-messages",
				provider: model.provider,
				model: model.id,
				usage: USAGE,
				stopReason: "stop",
				timestamp: Date.now(),
			} as AssistantMessage;
		});

		const handlers = new Map<string, (e: unknown, ctx: ExtensionContext) => Promise<void>>();
		const setSessionName = vi.fn();
		const appendUsage = vi.fn();
		sessionTitleExtension({
			on: (name: string, fn: (e: unknown, ctx: ExtensionContext) => Promise<void>) => handlers.set(name, fn),
			getSessionName: () => undefined,
			setSessionName,
			appendUsage,
		} as unknown as ExtensionAPI);

		const opus = makeModel("anthropic", "claude-opus-4-6");
		const sonnet = makeModel("anthropic", "claude-sonnet-4-6");
		const haiku = makeModel("anthropic", "claude-haiku-4-5");
		await handlers.get("agent_settled")?.({}, {
			hasUI: true,
			model: opus,
			modelRegistry: { getAvailable: () => [opus, sonnet, haiku] },
			sessionManager: {
				getBranch: () => [{ type: "message", message: { role: "user", content: "Fix the parser bug" } }],
				// No name yet, so not a user-chosen one.
				getSessionNameSource: () => undefined,
			},
		} as unknown as ExtensionContext);

		expect(calledModels).toEqual(["anthropic/claude-haiku-4-5"]);
		expect(setSessionName).toHaveBeenCalledWith("Fix Parser Bug", { source: "auto" });
		expect(appendUsage).toHaveBeenCalledWith("session-title", "anthropic", "claude-haiku-4-5", USAGE);
	});

	it("respects NYCODE_MODEL_LOCK and falls back to ctx.model when Haiku is locked out", async () => {
		process.env.NYCODE_MODEL_LOCK = paraEnv({ version: 1, models: { "anthropic/claude-sonnet-4-6": ["medium"] } });
		const calledModels: string[] = [];
		setCompleteBackend(async (model) => {
			calledModels.push(model.id);
			return {
				role: "assistant",
				content: [{ type: "text", text: "Locked Title" }],
				api: "anthropic-messages",
				provider: model.provider,
				model: model.id,
				usage: USAGE,
				stopReason: "stop",
				timestamp: Date.now(),
			} as AssistantMessage;
		});

		const handlers = new Map<string, (e: unknown, ctx: ExtensionContext) => Promise<void>>();
		const setSessionName = vi.fn();
		const appendUsage = vi.fn();
		sessionTitleExtension({
			on: (name: string, fn: (e: unknown, ctx: ExtensionContext) => Promise<void>) => handlers.set(name, fn),
			getSessionName: () => undefined,
			setSessionName,
			appendUsage,
		} as unknown as ExtensionAPI);

		const sonnet = makeModel("anthropic", "claude-sonnet-4-6");
		const haiku = makeModel("anthropic", "claude-haiku-4-5");
		await handlers.get("agent_settled")?.({}, {
			hasUI: true,
			model: sonnet,
			modelRegistry: { getAvailable: () => [sonnet, haiku] },
			sessionManager: {
				getBranch: () => [{ type: "message", message: { role: "user", content: "Refactor auth" } }],
				// No name yet, so not a user-chosen one.
				getSessionNameSource: () => undefined,
			},
		} as unknown as ExtensionContext);

		expect(calledModels).toEqual(["claude-sonnet-4-6"]);
		expect(setSessionName).toHaveBeenCalledWith("Locked Title", { source: "auto" });
		expect(appendUsage).toHaveBeenCalledWith("session-title", "anthropic", "claude-sonnet-4-6", USAGE);
	});
});
