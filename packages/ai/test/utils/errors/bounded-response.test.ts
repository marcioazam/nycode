import { describe, expect, it } from "vitest";
import {
	ResponseBodyTooLargeError,
	readBoundedErrorResponse,
	readBoundedResponseJson,
	readBoundedResponseText,
} from "../../../src/utils/errors/error-body.ts";

const encoder = new TextEncoder();

/** A body that delivers `chunks` and then stays open, like a stalled connection. */
function stalledBody(...chunks: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
		},
	});
}

function closedBody(...chunks: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

describe("readBoundedResponseText", () => {
	it("reads a body within the limit", async () => {
		await expect(readBoundedResponseText(new Response(closedBody("ab", "cd")), { maxBytes: 10 })).resolves.toBe(
			"abcd",
		);
	});

	it("throws ResponseBodyTooLargeError for a body over the limit and for a declared length over it", async () => {
		await expect(readBoundedResponseText(new Response(closedBody("abcdef")), { maxBytes: 4 })).rejects.toBeInstanceOf(
			ResponseBodyTooLargeError,
		);
		const declared = new Response("ab", { headers: { "content-length": "99" } });
		await expect(readBoundedResponseText(declared, { maxBytes: 4 })).rejects.toThrow(
			"maximum allowed size of 4 bytes",
		);
	});

	it("truncates at the limit and marks the cut when asked to", async () => {
		const text = await readBoundedResponseText(new Response(closedBody("abcdef")), { maxBytes: 4, truncate: true });
		expect(text).toBe("abcd... [truncated after 4 bytes]");
	});

	// Aborting cancels the reader, and a cancelled `read()` reports the end of the body.
	it("rejects with the abort reason when the signal aborts mid-body instead of returning the partial text", async () => {
		const controller = new AbortController();
		const reading = readBoundedResponseText(new Response(stalledBody('{"partial":')), { signal: controller.signal });
		await new Promise((resolve) => setTimeout(resolve, 10));
		controller.abort(new Error("caller aborted"));
		await expect(reading).rejects.toThrow("caller aborted");
	});

	it("rejects readBoundedResponseJson with the abort reason, not a JSON syntax error", async () => {
		const controller = new AbortController();
		const reading = readBoundedResponseJson(new Response(stalledBody('{"partial":')), { signal: controller.signal });
		await new Promise((resolve) => setTimeout(resolve, 10));
		controller.abort(new Error("caller aborted"));
		await expect(reading).rejects.toThrow("caller aborted");
	});

	it("rejects at once for an aborted signal", async () => {
		await expect(
			readBoundedResponseText(new Response(closedBody("x")), { signal: AbortSignal.abort(new Error("early")) }),
		).rejects.toThrow("early");
	});
});

describe("readBoundedErrorResponse", () => {
	it("truncates an oversized error body instead of failing", async () => {
		const text = await readBoundedErrorResponse(new Response(closedBody("x".repeat(100))), { maxBytes: 10 });
		expect(text).toBe(`${"x".repeat(10)}... [truncated after 10 bytes]`);
	});

	it("collapses a Cloudflare challenge page into a short diagnostic", async () => {
		const response = new Response("<html><title>Just a moment...</title></html>", {
			status: 403,
			headers: { "content-type": "text/html", server: "cloudflare", "cf-ray": "8abc1234def56789-GRU" },
		});
		await expect(readBoundedErrorResponse(response)).resolves.toBe(
			"Cloudflare challenge/block page (status 403, cf-ray: 8abc1234def56789-GRU)",
		);
	});
});

describe("ResponseBodyTooLargeError", () => {
	it("has no status property unless a status was given", () => {
		expect("status" in new ResponseBodyTooLargeError(10)).toBe(false);
		expect(new ResponseBodyTooLargeError(10, 502).status).toBe(502);
		expect(new ResponseBodyTooLargeError(10, 502).message).toContain("(HTTP 502)");
	});
});
