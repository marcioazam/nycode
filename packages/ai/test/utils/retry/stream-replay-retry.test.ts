import { describe, expect, it } from "vitest";
import { fauxAssistantMessage } from "../../../src/providers/faux.ts";
import type { AssistantMessageEvent } from "../../../src/types/messages.ts";
import { withReplaySafeStreamRetry } from "../../../src/utils/retry/stream-replay-retry.ts";
import { AssistantMessageEventStream } from "../../../src/utils/stream/event-stream.ts";

const model = { api: "faux", provider: "faux", id: "faux-model" };

describe("withReplaySafeStreamRetry", () => {
	it("discards uncommitted prelude events on transient error or empty stop, then commits once text_delta arrives", async () => {
		const attempts: number[] = [];
		const stream = withReplaySafeStreamRetry(
			(attempt) => {
				attempts.push(attempt);
				const s = new AssistantMessageEventStream();
				const partial = fauxAssistantMessage("");
				queueMicrotask(() => {
					s.push({ type: "start", partial });
					if (attempt === 0) {
						s.push({ type: "toolcall_start", contentIndex: 0, partial });
						s.push({
							type: "error",
							reason: "error",
							error: fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }),
						});
						return;
					}
					if (attempt === 1) {
						// Empty stop completion
						s.push({
							type: "done",
							reason: "stop",
							message: { ...partial, content: [] },
						});
						return;
					}
					const finalMsg = fauxAssistantMessage("hello world");
					s.push({ type: "text_start", contentIndex: 0, partial });
					s.push({ type: "text_delta", contentIndex: 0, delta: "hello world", partial: finalMsg });
					s.push({ type: "text_end", contentIndex: 0, content: "hello world", partial: finalMsg });
					s.push({ type: "done", reason: "stop", message: finalMsg });
				});
				return s;
			},
			{ model },
		);

		const events: AssistantMessageEvent[] = [];
		for await (const ev of stream) events.push(ev);

		expect(attempts).toEqual([0, 1, 2]);
		expect(events.map((e) => e.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
	});

	it("never retries once substantive text_delta has been emitted", async () => {
		let calls = 0;
		const stream = withReplaySafeStreamRetry(
			() => {
				calls++;
				const s = new AssistantMessageEventStream();
				const partial = fauxAssistantMessage("part");
				queueMicrotask(() => {
					s.push({ type: "start", partial });
					s.push({ type: "text_delta", contentIndex: 0, delta: "part", partial });
					s.push({
						type: "error",
						reason: "error",
						error: fauxAssistantMessage("part", { stopReason: "error", errorMessage: "529 overloaded" }),
					});
				});
				return s;
			},
			{ model },
		);

		const events: AssistantMessageEvent[] = [];
		for await (const ev of stream) events.push(ev);
		expect(calls).toBe(1);
		expect(events.at(-1)?.type).toBe("error");
	});

	it("ends with an error message when produceStream throws", async () => {
		const stream = withReplaySafeStreamRetry(
			() => {
				throw new Error("boom");
			},
			{ model, maxPreContentRetries: 0 },
		);

		const events: AssistantMessageEvent[] = [];
		for await (const ev of stream) events.push(ev);
		const message = await stream.result();

		expect(events.map((e) => e.type)).toEqual(["error"]);
		expect(message).toMatchObject({
			role: "assistant",
			api: "faux",
			provider: "faux",
			model: "faux-model",
			stopReason: "error",
			errorMessage: "boom",
			content: [],
		});
	});

	it("ends with an error message when the stream stops without a done or error event", async () => {
		let calls = 0;
		const stream = withReplaySafeStreamRetry(
			() => {
				calls++;
				const s = new AssistantMessageEventStream();
				queueMicrotask(() => {
					s.push({ type: "start", partial: fauxAssistantMessage("") });
					s.end();
				});
				return s;
			},
			{ model },
		);

		const events: AssistantMessageEvent[] = [];
		for await (const ev of stream) events.push(ev);
		const message = await stream.result();

		// "Stream ended without ..." is a retryable pre-content error: two retries, then the error is surfaced.
		expect(calls).toBe(3);
		expect(events.map((e) => e.type)).toEqual(["start", "error"]);
		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("Stream ended without a done or error event");
	});

	// The `model` option is optional (public export): without it the failure message keeps the streamed identity.
	it("stamps the streamed identity on the failure message when no model option is given", async () => {
		const streamedIdentity = { ...fauxAssistantMessage(""), api: "faux-api", provider: "faux-provider", model: "m1" };
		const stream = withReplaySafeStreamRetry(
			() => {
				const s = new AssistantMessageEventStream();
				queueMicrotask(() => {
					s.push({ type: "start", partial: streamedIdentity });
					s.end();
				});
				return s;
			},
			{ maxPreContentRetries: 0 },
		);

		for await (const _event of stream) {
			// drain
		}
		expect(await stream.result()).toMatchObject({
			api: "faux-api",
			provider: "faux-provider",
			model: "m1",
			stopReason: "error",
		});
	});

	it("stamps unknown identity when produceStream throws before any event and no model option is given", async () => {
		const stream = withReplaySafeStreamRetry(
			() => {
				throw new Error("boom");
			},
			{ maxPreContentRetries: 0 },
		);

		for await (const _event of stream) {
			// drain
		}
		expect(await stream.result()).toMatchObject({ api: "unknown", provider: "unknown", model: "unknown" });
	});

	it("reports an aborted message when produceStream throws after the signal aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const stream = withReplaySafeStreamRetry(
			() => {
				throw new Error("This operation was aborted");
			},
			{ model, signal: controller.signal },
		);

		const message = await stream.result();
		expect(message.stopReason).toBe("aborted");
		expect(message.errorMessage).toBe("This operation was aborted");
	});
});
