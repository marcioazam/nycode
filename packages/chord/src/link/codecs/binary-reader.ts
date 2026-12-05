// The binary codec's reader (2b): a message's bytes read field by field, every read bounds-checked, parts and byte
// segments as views of the message (never copied, unparsed and not inflated), fingerprints and incarnations spelled
// out as hex in place — no array, join or concatenation per field.

import type { FailedMember } from "../protocol/message.ts";
import { DeflatedPart, type Part } from "../protocol/part.ts";
import { parseJson, readUtf8 } from "../protocol/values.ts";
import { DEFLATED, PRESENT, SEGMENTS } from "./binary-format.ts";

const UTF8 = new TextEncoder();

/** Reads a message's bytes; every read is bounds-checked, segments are views of the message. */
export class Reader {
	readonly #bytes: Uint8Array;
	#offset = 0;

	constructor(bytes: Uint8Array) {
		this.#bytes = bytes;
	}

	byte(): number {
		const byte = this.#bytes[this.#offset];
		if (byte === undefined) throw new Error("binary: the message ends early");
		this.#offset++;
		return byte;
	}

	/** An unsigned LEB128 varint of at most 8 bytes, at most a safe integer. */
	varint(): number {
		let value = 0;
		let scale = 1;
		for (let read = 1; ; read++) {
			if (read > 8) throw new Error("binary: a varint does not fit");
			const byte = this.byte();
			value += (byte & 0x7f) * scale;
			if (value > Number.MAX_SAFE_INTEGER) throw new Error("binary: a varint does not fit");
			if (byte < 0x80) return value;
			scale *= 0x80;
		}
	}

	raw(length: number): Uint8Array {
		const at = this.#skip(length);
		return this.#bytes.subarray(at, at + length);
	}

	string(): string {
		return readUtf8(this.raw(this.varint()));
	}

	/** 8 bytes (a fingerprint) as lowercase hex, read in place (no view per field). */
	fingerprint(): string {
		const at = this.#skip(8);
		return hexText(this.#bytes, at);
	}

	/** 16 bytes as a UUID's text, read in place. */
	uuid(): string {
		const at = this.#skip(16);
		return uuid(this.#bytes, at);
	}

	/** The offset of the next `length` bytes, which it passes. */
	#skip(length: number): number {
		if (length > this.#bytes.byteLength - this.#offset) throw new Error("binary: the message ends early");
		const at = this.#offset;
		this.#offset += length;
		return at;
	}

	json(): unknown {
		return parseJson(this.raw(this.varint()));
	}

	/** A part as a view of the message, unparsed and not inflated. */
	part(): Uint8Array | DeflatedPart {
		const prefix = this.varint();
		const bytes = this.raw(Math.floor(prefix / 2));
		return prefix % 2 === DEFLATED ? new DeflatedPart(bytes) : bytes;
	}

	/** A list: its count (each element takes at least a byte, so it cannot pass the message's end), then its elements. */
	list<T>(read: (reader: Reader) => T): T[] {
		return this.#elements(this.varint(), read);
	}

	/**
	 * `count` elements, pushed: a packed list as `Array.from` made it (a list made at its length has holes to its
	 * readers' code), without its array-like and its calls.
	 */
	#elements<T>(count: number, read: (reader: Reader) => T): T[] {
		if (count > this.#bytes.byteLength - this.#offset) throw new Error("binary: a count does not fit");
		// Most lists hold none or one: as literals they have no slack (a first `push` reserves 17 slots).
		if (count === 0) return [];
		if (count === 1) return [read(this)];
		const list: T[] = [];
		for (let index = 0; index < count; index++) list.push(read(this));
		return list;
	}

	/**
	 * A payload part set on `message` under `key`, left absent when not present, with its segments when marked as
	 * carrying them.
	 */
	payload<K extends string>(message: { [P in K]?: Part } & { segments?: readonly Uint8Array[] }, key: K): void {
		const flags = this.varint();
		if (flags === 0) return;
		if (flags !== PRESENT && flags !== (PRESENT | SEGMENTS)) throw new Error("binary: unknown payload flags");
		// A key of the message's own payload field.
		(message as Record<K, Part>)[key] = this.part();
		if (flags === PRESENT) return;
		const lengths = this.list(readVarint);
		message.segments = lengths.map((length) => this.raw(length));
	}

	failed(): FailedMember[] {
		return this.failedEntries(this.varint());
	}

	/** `count` failed members, as `Writer.failed` writes them after their count. */
	failedEntries(count: number): FailedMember[] {
		return this.#elements(count, readFailedMember);
	}

	/** The message is consumed exactly. */
	end(): void {
		if (this.#offset !== this.#bytes.byteLength) throw new Error("binary: bytes after the message");
	}
}

/**
 * The readers of a list's elements: module functions taking the reader, so a list costs no closure per decode (lists
 * are read for every `bound`, `state` and `event`).
 */
export function readVarint(reader: Reader): number {
	return reader.varint();
}

/** A list element that is a UUID (a hold's chain of instances). */
export function readUuid(reader: Reader): string {
	return reader.uuid();
}

function readFailedMember(reader: Reader): FailedMember {
	// The message schema checks each error's shape.
	return { member: reader.varint(), error: reader.json() as FailedMember["error"] };
}

/** The ASCII of the lowercase hex digits. */
const DIGITS = UTF8.encode("0123456789abcdef");

/**
 * Where decoded hex is spelled out before it is read as one string (a flat one: no array, join or concatenation per
 * fingerprint or incarnation); one decode at a time uses them.
 */
const FINGERPRINT_TEXT = new Uint8Array(16);

const UUID_TEXT = UTF8.encode("00000000-0000-0000-0000-000000000000");

/** The 8 bytes of `bytes` from `at` (a fingerprint) as lowercase hex. */
function hexText(bytes: Uint8Array, at: number): string {
	for (let index = 0; index < 8; index++) {
		const byte = bytes[at + index]!;
		FINGERPRINT_TEXT[index * 2] = DIGITS[byte >> 4]!;
		FINGERPRINT_TEXT[index * 2 + 1] = DIGITS[byte & 15]!;
	}
	return readUtf8(FINGERPRINT_TEXT);
}

/** Where each of a UUID's 16 bytes is spelled in its text: two digits, after its dashes. */
const UUID_AT = [0, 2, 4, 6, 9, 11, 14, 16, 19, 21, 24, 26, 28, 30, 32, 34];

/** The 16 bytes of `bytes` from `at` as a UUID's text. */
function uuid(bytes: Uint8Array, at: number): string {
	for (let index = 0; index < 16; index++) {
		const byte = bytes[at + index]!;
		const to = UUID_AT[index]!;
		UUID_TEXT[to] = DIGITS[byte >> 4]!;
		UUID_TEXT[to + 1] = DIGITS[byte & 15]!;
	}
	return readUtf8(UUID_TEXT);
}
