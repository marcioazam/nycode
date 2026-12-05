import { type AssistantMessage, fauxAssistantMessage, type Models } from "@nycode/ai";
import { MemoryStorage } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { allEntries, type ChatSetup, chatSetup, openChat, textOf } from "../../support/chat-support.ts";
import { context } from "../../support/session-support.ts";

/** `models` with `streamSimple` replaced. */
function withStream(models: Models, streamSimple: Models["streamSimple"]): Models {
	return new Proxy(models, {
		get(target, property) {
			if (property === "streamSimple") return streamSimple;
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/**
 * A stream that shows one partial and then stops: no `done` or `error` event, and no result either, which is what
 * `AssistantMessageEventStream.end()` leaves when its source ended without a final message.
 */
function stoppedStream(): ReturnType<Models["streamSimple"]> {
	const events = async function* () {
		yield { type: "start", partial: fauxAssistantMessage("partial", { stopReason: "pending" }) };
	};
	return { [Symbol.asyncIterator]: events, result: () => new Promise<never>(() => {}) } as unknown as ReturnType<
		Models["streamSimple"]
	>;
}

const ENDED = "The model stream ended without a final event";

describe("a model stream that stops without a final event", () => {
	// Without the fix `streamResponse()` awaits `result()` forever: the submission never settles and the test times out.
	it("ends the attempt as an error answer that keeps what streamed", async () => {
		const base = chatSetup();
		base.settings.retry = { enabled: false };
		const setup: ChatSetup = { ...base, models: withStream(base.models, stoppedStream) };
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		harness.resume();
		const submission = await root.submit({ type: "input", content: "hi" }, context);
		expect(await submission.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: ENDED,
		});
		const entries = await allEntries(root);
		expect(entries.map((entry) => entry.kind)).toEqual(["nycode.user", "nycode.assistant"]);
		const answer = entries[1]!.model![0] as AssistantMessage;
		expect(answer).toMatchObject({ role: "assistant", stopReason: "error", errorMessage: ENDED, provider: "faux" });
		expect(textOf(answer)).toBe("partial");
		await harness.close(context);
	});

	it("retries it under the retry policy like a dropped connection", async () => {
		const base = chatSetup();
		base.faux.setResponses([fauxAssistantMessage("recovered")]);
		base.settings.retry = { enabled: true, maxRetries: 2, baseDelayMs: 1 };
		let requests = 0;
		const streamSimple: Models["streamSimple"] = (model, request, options) => {
			requests++;
			return requests === 1 ? stoppedStream() : base.models.streamSimple(model, request, options);
		};
		const setup: ChatSetup = { ...base, models: withStream(base.models, streamSimple) };
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		harness.resume();
		const submission = await root.submit({ type: "input", content: "hi" }, context);
		expect((await submission.wait(context)).status).toBe("done");
		expect(requests).toBe(2);
		const entries = await allEntries(root);
		expect(entries.map((entry) => entry.kind)).toEqual(["nycode.user", "nycode.assistant", "nycode.assistant"]);
		expect((entries[1]!.model![0] as AssistantMessage).errorMessage).toBe(ENDED);
		expect(textOf(entries[2]!.model![0])).toBe("recovered");
		await harness.close(context);
	});
});
