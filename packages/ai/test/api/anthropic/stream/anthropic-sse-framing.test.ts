import { describe, expect, it, vi } from "vitest";
import { stream as streamAnthropic } from "../../../../src/api/anthropic/anthropic-messages.ts";
import { MAX_SSE_EVENT_CHARS } from "../../../../src/api/anthropic/anthropic-transport.ts";
import {
	bodyFromChunks,
	context,
	encodeSse,
	fakeClient,
	fullReply,
	messageStart,
	model,
	sseResponse,
} from "./anthropic-stream-fixtures.ts";

const MIB_CHUNK = "a".repeat(1024 * 1024);

async function run(chunks: string[]) {
	return streamAnthropic(model, context, { client: fakeClient(sseResponse(bodyFromChunks(chunks))) }).result();
}

describe("Anthropic SSE line framing", () => {
	// A CRLF split between two network chunks must stay one line break: the lone CR ends the line, and a
	// reader that treats the LF that starts the next chunk as a second break ends the event too early.
	it("reads CRLF line breaks that arrive in two chunks", async () => {
		const text = encodeSse(fullReply(), "\r\n");
		const crPositions = [...text.matchAll(/\r/g)].map((match) => match.index);
		expect(crPositions.length).toBeGreaterThan(10);
		for (const position of crPositions) {
			const result = await run([text.slice(0, position + 1), text.slice(position + 1)]);
			expect(result.stopReason, `split after the CR at ${position}`).toBe("stop");
			expect(result.content).toEqual([{ type: "text", text: "Hello" }]);
		}
	});

	it("reads bare CR line breaks and a final event without its closing blank line", async () => {
		const result = await run([encodeSse(fullReply(), "\r").slice(0, -1)]);
		expect(result.stopReason).toBe("stop");
		expect(result.content).toEqual([{ type: "text", text: "Hello" }]);
	});

	it("ignores keep-alive comments between events without letting them pile up", async () => {
		// ~17M characters of comment-only "events": more than one event may hold.
		const keepAlive = `: ${"k".repeat(1000)}\n\n`.repeat(1000);
		const chunks = Array.from({ length: Math.ceil(MAX_SSE_EVENT_CHARS / keepAlive.length) + 1 }, () => keepAlive);
		const result = await run([...chunks, encodeSse(fullReply())]);
		expect(result.stopReason).toBe("stop");
		expect(result.content).toEqual([{ type: "text", text: "Hello" }]);
	});
});

describe("Anthropic SSE memory bounds", () => {
	it("fails a line that never ends instead of buffering it", async () => {
		const chunks = [
			"event: message_start\ndata: ",
			...Array(MAX_SSE_EVENT_CHARS / MIB_CHUNK.length + 1).fill(MIB_CHUNK),
		];
		const result = await run(chunks);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/SSE line exceeds/);
	});

	it("fails an event whose data lines never reach a blank line", async () => {
		const lines = `data: ${"x".repeat(1000)}\n`.repeat(1000);
		const chunks = Array.from({ length: Math.ceil(MAX_SSE_EVENT_CHARS / lines.length) + 1 }, () => lines);
		const result = await run(["event: message_start\n", ...chunks]);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/SSE event exceeds/);
	});

	it("keeps the content already delivered when a later event is oversized", async () => {
		const delivered = encodeSse([messageStart, ...fullReply().slice(1, 3)]);
		const result = await run([delivered, "event: content_block_delta\ndata: ", ...Array(17).fill(MIB_CHUNK)]);
		expect(result.stopReason).toBe("error");
		expect(result.content).toEqual([{ type: "text", text: "Hello" }]);
	});
});

describe("Anthropic SSE reader lifecycle", () => {
	// The body must be cancelled, not just unlocked, or the connection stays open until the server gives up.
	it("cancels the body when an error event ends the stream", async () => {
		const onCancel = vi.fn();
		const chunks = [
			encodeSse([messageStart]),
			'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
		];
		const result = await streamAnthropic(model, context, {
			client: fakeClient(sseResponse(bodyFromChunks(chunks, { stayOpen: true, onCancel }))),
		}).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("overloaded_error: Overloaded");
		expect(result.errorMessage).not.toContain('{"type"');
		await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
	});

	// The idle timeout leaves the stalled read behind; the body must still be released.
	it("cancels a stalled body when the idle timeout fires", async () => {
		const onCancel = vi.fn();
		const body = bodyFromChunks([encodeSse([messageStart])], { stayOpen: true, onCancel });
		const result = await streamAnthropic(model, context, {
			client: fakeClient(sseResponse(body)),
			env: { NYCODE_STREAM_IDLE_MS: "30" },
		}).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/Stream idle timeout after 30ms/);
		await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
	});

	// A client that ignores the signal (custom fetch) leaves the read pending: the abort must still end it.
	it("ends a pending read and cancels the body when the request is aborted", async () => {
		const onCancel = vi.fn();
		const abort = new AbortController();
		const body = bodyFromChunks([encodeSse([messageStart])], { stayOpen: true, onCancel });
		const pending = streamAnthropic(model, context, {
			client: fakeClient(sseResponse(body)),
			signal: abort.signal,
		}).result();
		await new Promise((resolve) => setTimeout(resolve, 20));
		abort.abort();
		const result = await pending;
		expect(result.stopReason).toBe("aborted");
		expect(result.errorMessage).toMatch(/Request was aborted/);
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it("does not cancel a body that was read to its end", async () => {
		const onCancel = vi.fn();
		const result = await streamAnthropic(model, context, {
			client: fakeClient(sseResponse(bodyFromChunks([encodeSse(fullReply())], { onCancel }))),
		}).result();
		expect(result.stopReason).toBe("stop");
		expect(onCancel).not.toHaveBeenCalled();
	});
});
