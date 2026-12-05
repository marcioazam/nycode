/**
 * Frames of the nycode-env wire protocol (docs/protocol.md):
 * `u32 length | u8 type | u32 id | u32 jsonLength | json | payload`, integers big-endian.
 */

export const REQUEST = 1;
export const RESULT = 2;
export const ERROR = 3;
export const EVENT = 4;
export const CANCEL = 5;
export const PING = 6;

/** Largest frame either side accepts: the bytes after the length field. */
export const MAX_FRAME = 16 * 1024 * 1024;
/** The type, id and JSON length of a frame, which its length counts. */
export const FRAME_HEADER_BYTES = 9;

export type Json = Record<string, unknown>;

export interface Frame {
	type: number;
	id: number;
	json: Json;
	payload: Uint8Array;
}

export function isJsonObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lone surrogates become U+FFFD, as Node encodes strings for system calls. */
function wellFormed(_key: string, value: unknown): unknown {
	return typeof value === "string" ? value.toWellFormed() : value;
}

export function encodeFrame(type: number, id: number, json: Json, payload: Uint8Array = new Uint8Array(0)): Buffer {
	const body = Buffer.from(JSON.stringify(json, wellFormed), "utf8");
	const header = Buffer.alloc(4 + FRAME_HEADER_BYTES);
	header.writeUInt32BE(FRAME_HEADER_BYTES + body.length + payload.length, 0);
	header.writeUInt8(type, 4);
	header.writeUInt32BE(id, 5);
	header.writeUInt32BE(body.length, 9);
	return Buffer.concat([header, body, payload]);
}

/**
 * Decode what follows a frame's length field; `undefined` when it is corrupt (too short, a JSON length beyond the
 * frame, or JSON that is not an object). The payload is a plain copy, not a view of `body`.
 */
export function decodeFrameBody(body: Buffer): Frame | undefined {
	if (body.length < FRAME_HEADER_BYTES) return undefined;
	const jsonEnd = FRAME_HEADER_BYTES + body.readUInt32BE(5);
	if (jsonEnd > body.length) return undefined;
	let json: unknown;
	try {
		json = JSON.parse(body.subarray(FRAME_HEADER_BYTES, jsonEnd).toString("utf8"));
	} catch {
		// Not JSON: corrupt, like the other cases.
		return undefined;
	}
	if (!isJsonObject(json)) return undefined;
	return { type: body.readUInt8(0), id: body.readUInt32BE(1), json, payload: new Uint8Array(body.subarray(jsonEnd)) };
}
