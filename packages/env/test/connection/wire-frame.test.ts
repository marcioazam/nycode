import { describe, expect, it } from "vitest";
import { decodeFrameBody, encodeFrame, RESULT } from "../../src/connection/wire-frame.ts";

/** The bytes after the length field: type, id, JSON length, then `rest`. */
function body(jsonLength: number, rest: string): Buffer {
	const header = Buffer.alloc(9);
	header.writeUInt8(RESULT, 0);
	header.writeUInt32BE(7, 1);
	header.writeUInt32BE(jsonLength, 5);
	return Buffer.concat([header, Buffer.from(rest, "utf8")]);
}

describe("decodeFrameBody", () => {
	it("round-trips what encodeFrame wrote", () => {
		const frame = decodeFrameBody(encodeFrame(RESULT, 7, { a: "\ud800" }, Uint8Array.of(0, 255)).subarray(4));
		expect(frame).toEqual({ type: RESULT, id: 7, json: { a: "\ufffd" }, payload: Uint8Array.of(0, 255) });
	});

	it("takes corrupt bodies as corrupt instead of throwing", () => {
		for (const [name, bytes] of [
			["shorter than the header", Buffer.alloc(8)],
			["JSON beyond the body", body(3, "{}")],
			["JSON length 2^32 - 1", body(0xffffffff, "{}")],
			["not JSON", body(3, "{x}")],
			["no JSON", body(0, "")],
			["JSON that is not an object", body(2, "[]")],
			["null", body(4, "null")],
		] as const) {
			expect(decodeFrameBody(bytes), name).toBeUndefined();
		}
	});
});
