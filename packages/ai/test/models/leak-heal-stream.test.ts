// NYCODE_LEAK_HEAL stream guard for open-weight gateways (audit finding 29).
import { describe, expect, it } from "vitest";
import { healLeakedReasoning, withLeakHeal } from "../../src/models/leak-heal-stream.ts";
import { fauxAssistantMessage } from "../../src/providers/faux.ts";
import type { AssistantMessage } from "../../src/types/messages.ts";
import type { Api, Model } from "../../src/types/model-types.ts";
import { AssistantMessageEventStream } from "../../src/utils/stream/event-stream.ts";

function model(provider: string): Model<Api> {
	return {
		id: "m",
		name: "M",
		api: "openai-completions",
		provider,
		baseUrl: "http://127.0.0.1:9/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32_000,
		maxTokens: 1024,
	};
}

function finished(message: AssistantMessage): AssistantMessageEventStream {
	const s = new AssistantMessageEventStream();
	queueMicrotask(() => {
		s.push({ type: "start", partial: message });
		if (message.stopReason === "error") {
			s.push({ type: "error", reason: "error", error: message });
			return;
		}
		const text = message.content.find((block) => block.type === "text")?.text ?? "";
		s.push({ type: "text_start", contentIndex: 0, partial: message });
		s.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
		s.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
		s.push({ type: "done", reason: "stop", message });
	});
	return s;
}

const leaked = fauxAssistantMessage("<think>plan the edit</think>Done.");
const heal = { NYCODE_LEAK_HEAL: "1" };

describe("withLeakHeal", () => {
	it("returns the provider stream itself when the flag is off", () => {
		const s = finished(leaked);
		expect(withLeakHeal(model("custom"), {}, undefined, () => s)).toBe(s);
	});

	it("returns the provider stream itself for first-party providers", () => {
		const s = finished(leaked);
		expect(withLeakHeal(model("anthropic"), heal, undefined, () => s)).toBe(s);
		expect(withLeakHeal(model("openai"), heal, undefined, () => s)).toBe(s);
	});

	it("retries a transient error before content and heals leaked reasoning in the final message", async () => {
		const attempts: number[] = [];
		const stream = withLeakHeal(model("custom"), heal, undefined, (attempt) => {
			attempts.push(attempt);
			return attempt === 0
				? finished(fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }))
				: finished(leaked);
		});
		const result = await stream.result();
		expect(attempts).toEqual([0, 1]);
		expect(result.content).toEqual([
			{ type: "thinking", thinking: "plan the edit" },
			{ type: "text", text: "Done." },
		]);
	});
});

describe("healLeakedReasoning", () => {
	it("returns the same message when no text leaks reasoning", () => {
		const clean = fauxAssistantMessage("plain answer");
		expect(healLeakedReasoning(clean)).toBe(clean);
	});
});
