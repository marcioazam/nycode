// experimental.modelIdentity: dynamic `model` section with provider/id; the static prefix never changes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import {
	buildSystemPrompt,
	normalizeBuildSystemPromptOptions,
	SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
} from "../../../src/core/prompts/system-prompt.ts";
import type { Settings } from "../../../src/core/settings/settings-schema.ts";
import modelIdentityExtension from "../../../src/extensions/model-identity/index.ts";

type Handler = (event: BeforeAgentStartEvent, ctx: ExtensionContext) => unknown;

function host(settings: Settings) {
	let handler: Handler | undefined;
	const api = {
		on: (name: string, fn: Handler) => {
			if (name === "before_agent_start") handler = fn;
		},
		getSettings: () => settings,
	} as unknown as ExtensionAPI;
	modelIdentityExtension(api);
	return (event: BeforeAgentStartEvent, model: { provider: string; id: string } | undefined) =>
		handler?.(event, { model } as unknown as ExtensionContext);
}

function makeEvent(): BeforeAgentStartEvent {
	const systemPromptOptions = normalizeBuildSystemPromptOptions({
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
		get systemPrompt() {
			return buildSystemPrompt(systemPromptOptions);
		},
	};
}

const staticPrefix = (prompt: string) => prompt.slice(0, prompt.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY));

describe("model-identity extension", () => {
	const saved = process.env.NYCODE_EXP_MODEL_IDENTITY;
	beforeEach(() => {
		delete process.env.NYCODE_EXP_MODEL_IDENTITY;
	});
	afterEach(() => {
		if (saved === undefined) delete process.env.NYCODE_EXP_MODEL_IDENTITY;
		else process.env.NYCODE_EXP_MODEL_IDENTITY = saved;
	});

	const on: Settings = { experimental: { modelIdentity: true } };

	it("adds a model section after the dynamic boundary and keeps the other sections", () => {
		const event = makeEvent();
		const before = event.systemPrompt;
		host(on)(event, { provider: "openai", id: "gpt-5.1" });
		const prompt = event.systemPrompt;
		expect(prompt).toContain("<model>\nYou are running as the model openai/gpt-5.1.\n</model>");
		expect(prompt.indexOf("<model>")).toBeGreaterThan(prompt.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY));
		expect(prompt).toContain("<mcp_servers>");
		expect(prompt).toContain("<cwd>");
		expect(staticPrefix(prompt)).toBe(staticPrefix(before));
	});

	it("a model switch changes only the model section", () => {
		const run = host(on);
		const first = makeEvent();
		run(first, { provider: "openai", id: "gpt-5.1" });
		const second = makeEvent();
		run(second, { provider: "anthropic", id: "claude-opus-4" });
		expect(second.systemPrompt).toContain("anthropic/claude-opus-4");
		expect(second.systemPrompt).not.toContain("openai/gpt-5.1");
		expect(second.systemPrompt.replace(/<model>[\s\S]*?<\/model>/, "")).toBe(
			first.systemPrompt.replace(/<model>[\s\S]*?<\/model>/, ""),
		);
	});

	it("adds nothing without the flag", () => {
		const event = makeEvent();
		const before = event.systemPrompt;
		host({})(event, { provider: "openai", id: "gpt-5.1" });
		expect(event.systemPrompt).toBe(before);
		expect(event.systemPromptOptions.sections.model).toBeUndefined();
	});

	it("adds nothing when there is no model", () => {
		const event = makeEvent();
		const before = event.systemPrompt;
		host(on)(event, undefined);
		expect(event.systemPrompt).toBe(before);
	});

	it("follows NYCODE_EXP_MODEL_IDENTITY over settings", () => {
		process.env.NYCODE_EXP_MODEL_IDENTITY = "1";
		const enabled = makeEvent();
		host({})(enabled, { provider: "openai", id: "gpt-5.1" });
		expect(enabled.systemPrompt).toContain("<model>");
		process.env.NYCODE_EXP_MODEL_IDENTITY = "0";
		const disabled = makeEvent();
		host(on)(disabled, { provider: "openai", id: "gpt-5.1" });
		expect(disabled.systemPrompt).not.toContain("<model>");
	});
});
