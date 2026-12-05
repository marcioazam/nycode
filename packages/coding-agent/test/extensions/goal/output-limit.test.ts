// The /goal evaluator and `type: prompt` hooks get the model's own output limit, as in Claude Code: a long
// verdict is never cut off mid-JSON. A model without a declared limit (maxTokens 0) gets the completion default.
import type { Api, AssistantMessage, Model, ModelsSimpleStreamOptions } from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import {
	type CompleteFn,
	modelOutputLimit,
	setCompleteBackend,
} from "../../../src/extensions/_shared/model/model-complete.ts";
import { runPromptHook } from "../../../src/extensions/claude-hooks/runners.ts";

const model = (maxTokens: number): Model<Api> =>
	({
		provider: "anthropic",
		api: "anthropic-messages",
		id: "m",
		reasoning: false,
		maxTokens,
	}) as unknown as Model<Api>;

afterEach(() => setCompleteBackend(null));

describe("model output limit", () => {
	it("is the model's declared limit, undefined when the model declares none", () => {
		expect(modelOutputLimit(model(64_000))).toBe(64_000);
		expect(modelOutputLimit(model(0))).toBeUndefined();
	});

	it("a prompt hook requests the model's own limit and reads a verdict longer than the old 512 cap", async () => {
		const seen: ModelsSimpleStreamOptions[] = [];
		const reason = "x".repeat(4_000);
		const backend: CompleteFn = async (_m, _c, options) => {
			seen.push(options);
			return {
				role: "assistant",
				content: [{ type: "text", text: `{"ok":false,"reason":"${reason}"}` }],
				stopReason: "stop",
				usage: {},
			} as unknown as AssistantMessage;
		};
		setCompleteBackend(backend);
		const result = await runPromptHook(
			{ type: "prompt", command: "", prompt: "judge $ARGUMENTS" },
			{},
			model(64_000),
			5_000,
		);
		expect(seen[0]?.maxTokens).toBe(64_000);
		expect(JSON.parse(result.stdout).reason).toHaveLength(4_000);
	});

	it("a model with no declared limit falls back to the completion default, never a cap of 0", async () => {
		const seen: ModelsSimpleStreamOptions[] = [];
		const backend: CompleteFn = async (_m, _c, options) => {
			seen.push(options);
			return {
				role: "assistant",
				content: [{ type: "text", text: '{"ok":true}' }],
				stopReason: "stop",
				usage: {},
			} as unknown as AssistantMessage;
		};
		setCompleteBackend(backend);
		await runPromptHook({ type: "prompt", command: "", prompt: "judge" }, {}, model(0), 5_000);
		expect(seen[0]?.maxTokens).toBeGreaterThan(0);
	});
});
