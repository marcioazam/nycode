// Audit finding 21: shrinking an RPC event to the client's frame cap.
import { describe, expect, it, vi } from "vitest";
import { RpcClient } from "../../../src/modes/rpc/client/rpc-client.ts";
import { serializeLimited } from "../../../src/modes/rpc/frame-limit.ts";

describe("serializeLimited", () => {
	it("returns small events unchanged", () => {
		const event = { type: "agent_start" };
		expect(serializeLimited(event, 16_384)).toBe(`${JSON.stringify(event)}\n`);
	});

	it("cuts the largest strings until the line fits and marks the frame", () => {
		const event = {
			type: "tool_execution_end",
			result: { content: [{ type: "text", text: "a".repeat(200_000) }] },
			small: "keep",
		};
		const line = serializeLimited(event, 16_384);
		expect(Buffer.byteLength(line)).toBeLessThanOrEqual(16_384);
		const parsed = JSON.parse(line) as {
			truncatedFrame: boolean;
			small: string;
			result: { content: Array<{ text: string }> };
		};
		expect(parsed.truncatedFrame).toBe(true);
		expect(parsed.small).toBe("keep");
		expect(parsed.result.content[0]?.text).toMatch(/^a{2048}…\[truncated 197952 chars\]$/);
	});

	it("falls back to a stub when many small strings still exceed the cap", () => {
		const event = { type: "message_end", parts: Array.from({ length: 5000 }, (_, i) => `part-${i}`) };
		expect(JSON.parse(serializeLimited(event, 16_384))).toEqual({
			type: "message_end",
			truncatedFrame: true,
			error: "event larger than 16384 bytes",
		});
	});
});

describe("RpcClient.setFrameLimit", () => {
	it("sends set_frame_limit", async () => {
		const client = new RpcClient();
		const send = vi.fn(async () => ({ type: "response", command: "set_frame_limit", success: true }));
		(client as unknown as { send: typeof send }).send = send;
		await client.setFrameLimit(1_048_576);
		expect(send).toHaveBeenCalledWith({ type: "set_frame_limit", maxBytes: 1_048_576 });
	});
});
