// experimental.gptPrompt: GPT base prompt through replaceDefaultInstructions, dynamic sections kept.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import {
	buildSystemPrompt,
	normalizeBuildSystemPromptOptions,
	SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
} from "../../../src/core/prompts/system-prompt.ts";
import type { Settings } from "../../../src/core/settings/settings-schema.ts";
import { gptBasePrompt } from "../../../src/extensions/gpt-base-prompt/gpt-prompt.ts";
import gptBasePromptExtension, { isGptModel } from "../../../src/extensions/gpt-base-prompt/index.ts";

const DEFAULT_PREAMBLE = "You are a coding assistant running inside Nycode";

type Handler = (event: BeforeAgentStartEvent, ctx: ExtensionContext) => unknown;

function host(settings: Settings) {
	let handler: Handler | undefined;
	const api = {
		on: (name: string, fn: Handler) => {
			if (name === "before_agent_start") handler = fn;
		},
		getSettings: () => settings,
	} as unknown as ExtensionAPI;
	gptBasePromptExtension(api);
	return (event: BeforeAgentStartEvent, model: { id: string; api: string } | undefined) =>
		handler?.(event, { model } as unknown as ExtensionContext);
}

function makeEvent(overrides: { customPrompt?: string } = {}): BeforeAgentStartEvent {
	const systemPromptOptions = normalizeBuildSystemPromptOptions({
		customPrompt: overrides.customPrompt,
		selectedTools: ["read", "bash"],
		toolSnippets: { read: "Read files", bash: "Run commands" },
		sections: { mcp_servers: "- docs: connected" },
		cwd: "/work/repo",
		includeDynamicBoundary: true,
	});
	return {
		type: "before_agent_start",
		messageType: "user",
		prompt: "hi",
		systemPromptOptions,
		// Nycode re-renders the prompt from the options, as the real event does
		get systemPrompt() {
			return buildSystemPrompt(systemPromptOptions);
		},
	} as unknown as BeforeAgentStartEvent;
}

describe("isGptModel", () => {
	it.each([
		[{ id: "gpt-5.1", api: "openai-completions" }, true],
		[{ id: "codex-mini", api: "openai-responses" }, true],
		[{ id: "o9", api: "openai-codex-responses" }, true],
		[{ id: "o9", api: "azure-openai-responses" }, true],
		[{ id: "claude-opus", api: "anthropic-messages" }, false],
		[{ id: "gemini-3", api: "google-generative-ai" }, false],
		[{ id: "my-gpt-5", api: "openai-completions" }, false],
	])("%j -> %s", (model, expected) => {
		expect(isGptModel(model)).toBe(expected);
	});
});

describe("model-prompt extension", () => {
	const saved = process.env.NYCODE_EXP_GPT_PROMPT;
	beforeEach(() => {
		delete process.env.NYCODE_EXP_GPT_PROMPT;
	});
	afterEach(() => {
		if (saved === undefined) delete process.env.NYCODE_EXP_GPT_PROMPT;
		else process.env.NYCODE_EXP_GPT_PROMPT = saved;
	});

	const on: Settings = { experimental: { gptPrompt: true } };
	const gpt = { id: "gpt-5.1", api: "openai-responses" };

	it("replaces the default instructions for a GPT model and keeps the dynamic sections", () => {
		const event = makeEvent();
		expect(event.systemPrompt).toContain(DEFAULT_PREAMBLE);
		host(on)(event, gpt);
		const prompt = event.systemPrompt;
		expect(prompt).toContain("# Autonomy");
		expect(prompt).not.toContain(DEFAULT_PREAMBLE);
		expect(prompt).not.toContain("<tools>");
		expect(prompt).not.toContain("<rules>");
		expect(prompt).toContain("<mcp_servers>\n- docs: connected\n</mcp_servers>");
		expect(prompt).toContain("<cwd>\n/work/repo\n</cwd>");
		expect(prompt.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY)).toBeGreaterThan(prompt.indexOf("# Autonomy"));
		expect(prompt.indexOf("<mcp_servers>")).toBeGreaterThan(prompt.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY));
	});

	it("does nothing without the flag", () => {
		const event = makeEvent();
		const before = event.systemPrompt;
		host({})(event, gpt);
		expect(event.systemPrompt).toBe(before);
	});

	it("does nothing for a non-GPT model even with the flag", () => {
		const event = makeEvent();
		const before = event.systemPrompt;
		host(on)(event, { id: "claude-opus-4", api: "anthropic-messages" });
		expect(event.systemPrompt).toBe(before);
	});

	it("does nothing when there is no model", () => {
		const event = makeEvent();
		const before = event.systemPrompt;
		host(on)(event, undefined);
		expect(event.systemPrompt).toBe(before);
	});

	it("is enabled by NYCODE_EXP_GPT_PROMPT=1 and disabled by =0 over settings", () => {
		process.env.NYCODE_EXP_GPT_PROMPT = "1";
		const enabled = makeEvent();
		host({})(enabled, gpt);
		expect(enabled.systemPrompt).toContain("# Autonomy");
		process.env.NYCODE_EXP_GPT_PROMPT = "0";
		const disabled = makeEvent();
		host(on)(disabled, gpt);
		expect(disabled.systemPrompt).toContain(DEFAULT_PREAMBLE);
	});

	it("leaves a prompt that is already custom alone", () => {
		const event = makeEvent({ customPrompt: "Custom base." });
		host(on)(event, gpt);
		expect(event.systemPrompt).toContain("Custom base.");
		expect(event.systemPrompt).not.toContain("# Autonomy");
	});
});

describe("gptBasePrompt", () => {
	it("is a one-page prompt that points at the harness docs", () => {
		const text = gptBasePrompt();
		expect(text.split(/\s+/).length).toBeLessThan(700);
		expect(text).toContain("Keep to the scope of the request");
		expect(text).toContain("Additional docs:");
	});
});
