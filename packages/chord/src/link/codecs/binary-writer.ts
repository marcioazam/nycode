// The binary codec's writer (2b): a message encoded straight into one buffer kept across messages, right-sized at
// its end — short ASCII text unit by unit, longer text encoded in place behind its length prefix, never encoded
// twice or copied on its own; a message past the kept buffer gets a buffer of its own, sized once from its parts.

import type { FailedMember, FollowSet, FreshMember, Message } from "../protocol/message.ts";
import { DeflatedPart, type Part } from "../protocol/part.ts";
import { DEFLATED, PRESENT, SEGMENTS } from "./binary-format.ts";

const UTF8 = new TextEncoder();

/** The buffer a writer starts with and keeps across messages: most messages fit (a hold, a `bound`, a state change). */
const BASE = 4096;

/** The largest buffer a writer keeps once it grew; each message of up to this size is copied out of it. */
const KEPT = 16 * 1024;

/** Writes messages, one at a time, into one growing buffer; each right-sized at its end. */
export class Writer {
	#buffer = new Uint8Array(BASE);
	/** The buffer it keeps across messages, grown up to `KEPT`; a message past it gets a buffer of its own. */
	#kept = this.#buffer;
	#length = 0;
	/** The message being encoded (`expect`), and whether a text of it fell short already (`#shortOfText`). */
	#message: Message | undefined;
	#sized = false;

	byte(byte: number): void {
		this.#reserve(1);
		this.#buffer[this.#length++] = byte;
	}

	/** An unsigned LEB128 varint of a safe integer. */
	varint(value: number): void {
		this.#reserve(8);
		let rest = value;
		while (rest >= 0x80) {
			this.#buffer[this.#length++] = (rest % 0x80) | 0x80;
			rest = Math.floor(rest / 0x80);
		}
		this.#buffer[this.#length++] = rest;
	}

	raw(bytes: Uint8Array): void {
		this.#reserve(bytes.byteLength);
		this.#buffer.set(bytes, this.#length);
		this.#length += bytes.byteLength;
	}

	/**
	 * `text`, lowercase hex of `length` bytes (a fingerprint), as those bytes. Throws on anything else. Read digit by
	 * digit into the buffer: a pattern test and an array per call cost more than the message's other fields.
	 */
	hex(text: string, length: number): void {
		if (text.length !== length * 2) throw notHex(length);
		this.#reserve(length);
		for (let index = 0; index < length; index++) {
			const high = digit(text.charCodeAt(index * 2));
			const low = digit(text.charCodeAt(index * 2 + 1));
			if (high < 0 || low < 0) throw notHex(length);
			this.#buffer[this.#length + index] = high * 16 + low;
		}
		this.#length += length;
	}

	/**
	 * A UUID (an incarnation) as its 16 bytes: its lowercase hex digits with every dash left out wherever it is, 32 of
	 * them. Throws on anything else.
	 */
	uuid(text: string): void {
		this.#reserve(16);
		let digits = 0;
		let high = 0;
		for (let index = 0; index < text.length; index++) {
			const unit = text.charCodeAt(index);
			if (unit === DASH) continue;
			const value = digit(unit);
			if (value < 0 || digits === 32) throw notHex(16);
			if (digits % 2 === 0) high = value;
			else this.#buffer[this.#length + (digits >> 1)] = high * 16 + value;
			digits++;
		}
		if (digits !== 32) throw notHex(16);
		this.#length += 16;
	}

	/** A length-prefixed UTF-8 string (`#text`). */
	string(text: string): void {
		this.#text(text, 1);
	}

	json(value: unknown): void {
		this.string(JSON.stringify(value) ?? "null");
	}

	/**
	 * A part: its text encoded in place, or its bytes (a part received) copied as they are, behind its length doubled,
	 * plus one when deflated.
	 */
	part(part: Part): void {
		if (typeof part === "string") {
			this.#text(part, 2);
			return;
		}
		const bytes = part instanceof DeflatedPart ? part.bytes : part;
		this.varint(bytes.byteLength * 2 + (part instanceof DeflatedPart ? DEFLATED : 0));
		this.raw(bytes);
	}

	/**
	 * Text behind its UTF-8 length times `scale` (2 for a part's prefix), encoded straight into the buffer: a short
	 * ASCII text unit by unit (`#ascii`); one below `LONG` units behind room for the longest prefix it may need, moved
	 * back over the room it did not (`#medium`); a long one (a snapshot's JSON) behind a fixed five-byte prefix, a padded
	 * varint, which readers accept. No text is encoded twice or on its own, and the largest value of a message is never
	 * copied.
	 */
	#text(text: string, scale: 1 | 2): void {
		if (text.length <= ASCII_UNITS) {
			const start = this.#length;
			this.varint(text.length * scale);
			if (this.#ascii(text)) return;
			this.#length = start;
		}
		if (text.length < LONG) {
			this.#medium(text, scale);
			return;
		}
		const slot = this.#length;
		// At least one byte per UTF-16 unit; more room is made when the text is not all ASCII.
		this.#room(LENGTH_SLOT + text.length);
		this.#length += LENGTH_SLOT;
		let read = 0;
		let rest = text;
		for (;;) {
			const done = UTF8.encodeInto(rest, this.#buffer.subarray(this.#length));
			read += done.read;
			this.#length += done.written;
			if (read >= text.length) break;
			rest = text.slice(read);
			// Its UTF-8 is longer than its units: it falls short once, then the rest fits (its exact bytes where Node's
			// `Buffer` counts them natively, else three a unit, the most; `finish` hands the buffer off or copies it).
			this.#shortOfText(utf8(rest));
		}
		let length = (this.#length - slot - LENGTH_SLOT) * scale;
		for (let index = 0; index < LENGTH_SLOT; index++) {
			this.#buffer[slot + index] = (length % 0x80) | (index < LENGTH_SLOT - 1 ? 0x80 : 0);
			length = Math.floor(length / 0x80);
		}
	}

	/**
	 * Text below `LONG` units: encoded with `encodeInto` behind room for the prefix of its most bytes (three per unit),
	 * then moved back to its actual prefix's end (minimal, as the length of an encoded copy gave it): one encode and no
	 * copy of its own (an encoded copy took 0.3 µs for any text; this 0.07 µs up to 1 KiB).
	 */
	#medium(text: string, scale: 1 | 2): void {
		const room = varintBytes(text.length * 3 * scale);
		const start = this.#length;
		// Room for one byte per unit first (ASCII, most JSON): a text that is not gets more room for its rest.
		this.#room(room + text.length);
		this.#length += room;
		let read = 0;
		while (read < text.length) {
			const rest = read === 0 ? text : text.slice(read);
			const done = UTF8.encodeInto(rest, this.#buffer.subarray(this.#length));
			read += done.read;
			this.#length += done.written;
			if (read < text.length) this.#shortOfText((text.length - read) * 3);
		}
		const buffer = this.#buffer;
		const written = this.#length - start - room;
		let length = written * scale;
		const prefix = varintBytes(length);
		if (prefix < room) buffer.copyWithin(start + prefix, start + room, start + room + written);
		for (let index = start; index < start + prefix; index++) {
			buffer[index] = index < start + prefix - 1 ? (length % 0x80) | 0x80 : length;
			length = Math.floor(length / 0x80);
		}
		this.#length = start + prefix + written;
	}

	/**
	 * `text`'s units as bytes when all are ASCII; otherwise nothing written (whatever it wrote is past the length) and
	 * `false`. No view of the buffer per string, as `encodeInto` needs; unit by unit is faster only for short text (2 ns
	 * a unit against 65 ns an `encodeInto`), so only up to `ASCII_UNITS`.
	 */
	#ascii(text: string): boolean {
		const units = text.length;
		this.#reserve(units);
		const buffer = this.#buffer;
		const at = this.#length;
		for (let index = 0; index < units; index++) {
			const unit = text.charCodeAt(index);
			if (unit >= 0x80) return false;
			buffer[at + index] = unit;
		}
		this.#length = at + units;
		return true;
	}

	/** A payload: its flags, then its part and, when marked, its segments (count, lengths, raw bytes). */
	payload(part: Part | undefined, segments: readonly Uint8Array[] | undefined): void {
		if (part === undefined) {
			this.varint(0);
			return;
		}
		this.varint(segments === undefined ? PRESENT : PRESENT | SEGMENTS);
		this.part(part);
		if (segments === undefined) return;
		this.varint(segments.length);
		for (const segment of segments) this.varint(segment.byteLength);
		for (const segment of segments) this.raw(segment);
	}

	failed(failed: readonly FailedMember[]): void {
		this.varint(failed.length);
		this.#failedEntries(failed);
	}

	/**
	 * A bound entry's failures and the number of the follow set its snapshot was made after (ERNDL-1242): the failure
	 * count times two, plus one when that number follows, so an entry made after no set costs no byte more.
	 */
	failedAndFollows(failed: readonly FailedMember[], follows: number | undefined): void {
		this.varint(failed.length * 2 + (follows === undefined ? 0 : 1));
		this.#failedEntries(failed);
		if (follows !== undefined) this.varint(follows);
	}

	/**
	 * A state entry's failures, retirements and fresh members (each its index and the number of the follow set that
	 * started it): the failure count times four, plus one when retirements follow, plus two when fresh members follow,
	 * so an entry with neither costs no byte more than its failures.
	 */
	failedRetiredAndFresh(
		failed: readonly FailedMember[],
		retired: readonly number[],
		fresh: readonly FreshMember[],
	): void {
		this.varint(failed.length * 4 + (retired.length > 0 ? 1 : 0) + (fresh.length > 0 ? 2 : 0));
		this.#failedEntries(failed);
		if (retired.length > 0) this.indexes(retired);
		if (fresh.length === 0) return;
		this.varint(fresh.length);
		for (const { member, n } of fresh) {
			this.varint(member);
			this.varint(n);
		}
	}

	/** A list of indexes: its length, then each. */
	indexes(indexes: readonly number[]): void {
		this.varint(indexes.length);
		for (const index of indexes) this.varint(index);
	}

	#failedEntries(failed: readonly FailedMember[]): void {
		for (const { member, error } of failed) {
			this.varint(member);
			this.json(error);
		}
	}

	/**
	 * The message: a right-sized copy out of the kept buffer; a message past it in a buffer of its own, handed off as a
	 * view when it ends within `SPARE` of its end (a large message is not copied), else copied right-sized.
	 */
	finish(): Uint8Array {
		const buffer = this.#buffer;
		const length = this.#length;
		if (buffer === this.#kept) return buffer.slice(0, length);
		// Within the larger of `SPARE` and an eighth of the message (an estimate over, a text grown): no second copy.
		const spare = buffer.byteLength - length;
		return spare <= Math.max(SPARE, length / 8) ? buffer.subarray(0, length) : buffer.slice(0, length);
	}

	/** Ready for the next message: empty, in its kept buffer (a buffer of a message past it is that message's). */
	reset(): void {
		this.#length = 0;
		this.#buffer = this.#kept;
		this.#message = undefined;
	}

	/**
	 * A message that takes about `bytes` (`partsLength`: exact for its parts but a text's UTF-8, a bound for the fields
	 * around them) starts in a buffer of its own of that size when it cannot fit the kept one: a frame of many parts
	 * past `KEPT` allocates one buffer, never regrowing by doublings, whatever frame came before it.
	 */
	expect(message: Message): void {
		this.#message = message;
		this.#sized = false;
		const bytes = partsLength(message, units);
		if (bytes > KEPT) this.#buffer = new Uint8Array(bytes);
	}

	/**
	 * A text did not fit (its UTF-8 is longer than its units): at the message's first such shortfall the whole message
	 * is sized once, every text at its exact UTF-8 (Node's `Buffer`) or else at three bytes a unit, so no later text
	 * of it falls short again; after that, grown as any field.
	 */
	#shortOfText(bytes: number): void {
		const message = this.#message;
		if (!this.#sized && message !== undefined) {
			this.#sized = true;
			// The texts already written are in the total: the buffer holds the whole message.
			this.#exactly(Math.max(bytes, partsLength(message, utf8) - this.#length));
			return;
		}
		// Sized once already (a field past its estimate: a failure's details): grown geometrically, never exactly.
		this.#reserve(bytes);
	}

	/**
	 * Room for a text's `bytes` by its units: past a buffer of its own (earlier texts' UTF-8 took more than their
	 * units), a shortfall of text (`#shortOfText`), which sizes the message once; else grown as any field.
	 */
	#room(bytes: number): void {
		if (this.#length + bytes <= this.#buffer.byteLength) return;
		if (this.#buffer === this.#kept) this.#reserve(bytes);
		else this.#shortOfText(bytes);
	}

	/** Grows the buffer to fit exactly `bytes` more and room for the small fields after them. */
	#exactly(bytes: number): void {
		const needed = this.#length + bytes;
		if (needed <= this.#buffer.byteLength) return;
		const grown = new Uint8Array(needed + SPARE);
		grown.set(this.#buffer.subarray(0, this.#length));
		this.#buffer = grown;
	}

	/** Grows the buffer to fit `bytes` more: doubled, or for a large chunk to its end plus room for the small fields after it. */
	#reserve(bytes: number): void {
		const needed = this.#length + bytes;
		if (needed <= this.#buffer.byteLength) return;
		const kept = this.#buffer === this.#kept;
		let size = Math.max(this.#buffer.byteLength * 2, needed + SPARE);
		// Leaving the kept buffer: what it needs and room for its small fields (`expect` sized a frame of large parts); a
		// buffer of its own that still falls short (a field past its estimate) doubles, as the base's did.
		if (kept && size > KEPT) size = needed + SPARE;
		const grown = new Uint8Array(size);
		grown.set(this.#buffer.subarray(0, this.#length));
		this.#buffer = grown;
		if (kept && size <= KEPT) this.#kept = grown;
	}
}

/** What the parts of `message` take, by their lengths (`Writer.expect`); 0 for a kind without parts. */
function partsLength(message: Message, count: (text: string) => number): number {
	// The message's own fields by a bound, each hold's exactly (a failure's JSON by a bound: they are rare).
	let bytes = 64;
	switch (message.kind) {
		case "bound":
			for (const { hold, granted, members, failed, follows } of message.holds) {
				bytes += varintBytes(hold) + varintBytes(granted.length) + varintBytes(members.length) + failures(failed);
				if (follows !== undefined) bytes += varintBytes(follows);
				for (const index of granted) bytes += varintBytes(index);
				for (const { member, value } of members) bytes += varintBytes(member) + partLength(value, count);
			}
			return bytes;
		case "state":
			for (const { hold, members, failed, retired, fresh } of message.holds) {
				bytes += varintBytes(hold) + varintBytes(members.length) + failures(failed);
				bytes += indexesLength(retired) + varintBytes(fresh.length);
				for (const { member, n } of fresh) bytes += varintBytes(member) + varintBytes(n);
				for (const { member, ops } of members) bytes += varintBytes(member) + partLength(ops, count);
			}
			return bytes;
		case "event":
			// An event's hold, member and stamp: three varints of at most 8 bytes.
			for (const { value } of message.events) bytes += 24 + partLength(value, count);
			return bytes;
		case "hold":
			return bytes + message.type.length * 3 + partLength(message.params, count) + followsLength(message.follows);
		case "follow":
			return bytes + indexesLength(message.members) + varintBytes(message.n);
		case "call":
			return bytes + partLength(message.args, count) + segmentsLength(message.segments);
		case "result":
			return bytes + partLength(message.value, count) + segmentsLength(message.segments);
		default:
			return bytes;
	}
}

/** What a list of indexes takes: its length and each index, as varints. */
function indexesLength(indexes: readonly number[]): number {
	let bytes = varintBytes(indexes.length);
	for (const index of indexes) bytes += varintBytes(index);
	return bytes;
}

/** What a hold's follow set takes: its indexes and its number; nothing without one. */
function followsLength(follows: FollowSet | undefined): number {
	return follows === undefined ? 0 : indexesLength(follows.members) + varintBytes(follows.n);
}

/**
 * What a hold's failed members take, by a small bound: their count, and per failure its index and a flat 64 B for its
 * error, which is not read (a peer may send any JSON there): a longer error grows the buffer, doubling, as the base's.
 */
function failures(failed: readonly FailedMember[]): number {
	return varintBytes(failed.length * 2 + 1) + failed.length * 72;
}

/** What a part takes on the wire with its length prefix (a text by its units: exact for ASCII, its UTF-8 may be longer). */
function partLength(part: Part | undefined, count: (text: string) => number): number {
	if (part === undefined) return 0;
	if (typeof part === "string") {
		const bytes = count(part);
		return bytes + (part.length < LONG ? varintBytes(bytes * 2) : LENGTH_SLOT);
	}
	const length = part instanceof DeflatedPart ? part.bytes.byteLength : part.byteLength;
	return length + varintBytes(length * 2 + 1);
}

function segmentsLength(segments: readonly Uint8Array[] | undefined): number {
	let bytes = 0;
	// A count and a length varint per segment, then its bytes.
	for (const segment of segments ?? NO_SEGMENTS) bytes += 8 + segment.byteLength;
	return bytes;
}

const NO_SEGMENTS: readonly Uint8Array[] = [];

/**
 * Node's `Buffer`, for its native count of a text's UTF-8 bytes (`#text`), where the platform has one: found on
 * `globalThis`, not imported, so this file loads in browsers and workerd too.
 */
const NATIVE = (globalThis as { Buffer?: { byteLength(text: string, encoding: "utf8"): number } }).Buffer;

/** A text by its units: exact for ASCII (the estimate before any text fell short). */
const units = (text: string): number => text.length;

/** A text by its UTF-8 bytes: exact where Node's `Buffer` counts them, else at three a unit, the most. */
const utf8 = (text: string): number => NATIVE?.byteLength(text, "utf8") ?? text.length * 3;

/** How many bytes the varint of `value` takes. */
function varintBytes(value: number): number {
	let bytes = 1;
	for (let rest = value; rest >= 0x80; rest = Math.floor(rest / 0x80)) bytes++;
	return bytes;
}

/** From this many UTF-16 units a string is encoded in chunks behind a fixed prefix. */
const LONG = 4096;

/** Up to this many UTF-16 units an ASCII text is written unit by unit: beyond (measured), `encodeInto` is faster. */
const ASCII_UNITS = 32;

/** The fixed length prefix of a long string: five varint bytes, up to 32 GiB (16 GiB for a part). */
const LENGTH_SLOT = 5;

/** The room left after a large chunk for the fields that follow it. */
const SPARE = 4096;

const DASH = 0x2d;

/** A lowercase hex digit's value; -1 for any other unit. */
function digit(unit: number): number {
	if (unit >= 0x30 && unit <= 0x39) return unit - 0x30;
	if (unit >= 0x61 && unit <= 0x66) return unit - 0x57;
	return -1;
}

function notHex(length: number): Error {
	return new Error(`binary: not ${length} bytes of hex`);
}
