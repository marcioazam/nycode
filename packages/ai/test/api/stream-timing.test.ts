import { describe, expect, it } from "vitest";
import { lazyStream } from "../../src/api/lazy.ts";
import type { AssistantMessage, AssistantMessageEvent } from "../../src/types/messages.ts";
import type { Api, Model } from "../../src/types/model-types.ts";

const model = { id: "m", provider: "p", api: "openai-responses" } as unknown as Model<Api>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function message(): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "hi" }],
		api: "openai-responses",
		provider: "p",
		model: "m",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 0,
	};
}

describe("per-call stream timing (K11)", () => {
	it("stamps firstTokenMs (first delta) and streamMs (done) on the done message usage", async () => {
		const final = message();
		async function* source(): AsyncGenerator<AssistantMessageEvent> {
			yield { type: "start", partial: final };
			await sleep(40);
			yield { type: "text_delta", contentIndex: 0, delta: "hi", partial: final };
			await sleep(40);
			yield { type: "done", reason: "stop", message: final };
		}
		const result = await (async () => {
			const stream = lazyStream(model, async () => source());
			for await (const _ of stream) {
				// drain
			}
			return stream.result();
		})();
		expect(result.usage.firstTokenMs).toBeGreaterThanOrEqual(35);
		expect(result.usage.streamMs).toBeGreaterThanOrEqual((result.usage.firstTokenMs ?? 0) + 35);
	});

	it("leaves firstTokenMs unset when no delta streamed and does not stamp errors", async () => {
		const final = message();
		async function* source(): AsyncGenerator<AssistantMessageEvent> {
			yield { type: "done", reason: "stop", message: final };
		}
		const stream = lazyStream(model, async () => source());
		const result = await stream.result();
		expect(result.usage.firstTokenMs).toBeUndefined();
		expect(result.usage.streamMs).toBeGreaterThanOrEqual(0);

		const failed = await lazyStream(model, async () => {
			throw new Error("boom");
		}).result();
		expect(failed.usage.streamMs).toBeUndefined();
	});
});
