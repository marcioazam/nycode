// The binary codec (2b): a kind byte (its high bit set when an origin follows as a varint, the next one when a trace
// carrier follows as JSON, slice 9, the third for a `call`'s old-work flag and an event `ack`), then the kind's fields
// as unsigned varints, length-prefixed UTF-8 strings, raw incarnation (16 bytes) and fingerprint (8 bytes), parts as
// length-prefixed bytes whose prefix also says whether the part is deflated (decoded as views of the message, never
// parsed or inflated here), and byte segments only beside payloads marked as carrying bytes. No outer length: links
// deliver whole messages.

import {
	type BoundEntry,
	CAUSE_KINDS,
	type Codec,
	type FreshMember,
	type Message,
	NO_FRESH,
	NO_RETIRED,
	type StateEntry,
} from "../protocol/message.ts";
import {
	CHAIN,
	FOLLOWS,
	INCARNATION,
	KIND_BYTES,
	KINDS,
	LIMIT,
	OLD,
	ORIGIN,
	PRINCIPAL,
	REBIND,
	TRACE,
} from "./binary-format.ts";
import { Reader, readUuid, readVarint } from "./binary-reader.ts";
import { Writer } from "./binary-writer.ts";

/** Messages as bytes; the default codec of every link. */
export const binaryCodec: Codec = {
	name: "binary",
	encode(message) {
		try {
			WRITER.expect(message);
			encodeMessage(message, WRITER);
			return WRITER.finish();
		} finally {
			WRITER.reset();
		}
	},
	decode(bytes) {
		const reader = new Reader(bytes);
		const byte = reader.byte();
		const kind = KINDS[byte & ~(ORIGIN | TRACE | OLD)];
		if (kind === undefined || (byte & OLD && kind !== "call" && kind !== "ack"))
			throw new Error("binary: an unknown kind");
		const origin = byte & ORIGIN ? reader.varint() : undefined;
		const trace = byte & TRACE ? reader.json() : undefined;
		const message = kind === "ack" && byte & OLD ? { kind, events: reader.varint() } : decodeFields(kind, reader);
		reader.end();
		// A fresh object; the message schema refuses an origin or a trace on a kind without one, and checks the trace.
		if (origin !== undefined) (message as { origin?: number }).origin = origin;
		if (trace !== undefined) (message as { trace?: unknown }).trace = trace;
		if (kind === "call" && byte & OLD) (message as { old?: true }).old = true;
		return message;
	},
};

/** Writes `message` with `writer`: its kind byte with its flags, its origin and trace, then its fields. */
function encodeMessage(message: Message, writer: Writer): void {
	// Encoded on any kind: the message schema, after decoding, refuses an origin on a kind that has none.
	const origin = (message as { readonly origin?: number }).origin;
	const trace = message.kind === "hold" || message.kind === "call" ? message.trace : undefined;
	const old =
		(message.kind === "call" && message.old === true) || (message.kind === "ack" && message.events !== undefined)
			? OLD
			: 0;
	writer.byte(
		KIND_BYTES.get(message.kind)! | (origin === undefined ? 0 : ORIGIN) | (trace === undefined ? 0 : TRACE) | old,
	);
	if (origin !== undefined) writer.varint(origin);
	if (trace !== undefined) writer.json(trace);
	encodeFields(message, writer);
}

function encodeFields(message: Message, writer: Writer): void {
	switch (message.kind) {
		case "hello":
			writer.varint(message.protocol);
			writer.uuid(message.incarnation);
			// 0 when absent: no window (a window is at least 1).
			writer.varint(message.calls ?? 0);
			return;
		case "hold": {
			writer.varint(message.hold);
			writer.string(message.type);
			writer.varint(message.version);
			writer.hex(message.fingerprint, 8);
			writer.part(message.params);
			const { address, principal, incarnation, chain, limit, follows, rebind } = message;
			writer.string(address.kind);
			writer.json(address.params);
			writer.byte(
				(principal === undefined ? 0 : PRINCIPAL) |
					(incarnation === undefined ? 0 : INCARNATION) |
					(chain === undefined ? 0 : CHAIN) |
					(limit === undefined ? 0 : LIMIT) |
					(follows === undefined ? 0 : FOLLOWS) |
					(rebind === true ? REBIND : 0),
			);
			if (principal !== undefined) writer.json(principal);
			if (incarnation !== undefined) writer.uuid(incarnation);
			if (chain !== undefined) {
				writer.varint(chain.length);
				for (const instance of chain) writer.uuid(instance);
			}
			if (limit !== undefined) writer.varint(limit);
			if (follows !== undefined) {
				writer.indexes(follows.members);
				writer.varint(follows.n);
			}
			return;
		}
		case "follow":
			writer.varint(message.hold);
			writer.indexes(message.members);
			writer.varint(message.n);
			return;
		case "release":
		case "loading":
			writer.varint(message.hold);
			return;
		case "retry":
			writer.varint(message.hold);
			writer.varint(message.hops);
			return;
		case "call":
			writer.varint(message.call);
			writer.varint(message.hold);
			writer.varint(message.method);
			writer.payload(message.args, message.segments);
			return;
		case "abort":
			writer.varint(message.call);
			return;
		case "bound":
			writer.varint(message.holds.length);
			for (const { hold, granted, members, failed, follows } of message.holds) {
				writer.varint(hold);
				writer.varint(granted.length);
				for (const name of granted) writer.varint(name);
				writer.varint(members.length);
				for (const { member, value } of members) {
					writer.varint(member);
					writer.part(value);
				}
				writer.failedAndFollows(failed, follows);
			}
			return;
		case "state":
			writer.varint(message.holds.length);
			for (const { hold, members, failed, retired, fresh } of message.holds) {
				writer.varint(hold);
				writer.varint(members.length);
				for (const { member, ops } of members) {
					writer.varint(member);
					writer.part(ops);
				}
				writer.failedRetiredAndFresh(failed, retired, fresh);
			}
			return;
		case "failed":
			writer.varint(message.hold);
			writer.byte(CAUSE_KINDS.indexOf(message.cause.kind));
			writer.json(message.cause.error);
			// 0 when absent, else one more than the delay.
			writer.varint(message.retryIn === undefined ? 0 : message.retryIn + 1);
			return;
		case "result":
			writer.varint(message.call);
			writer.payload(message.value, message.segments);
			return;
		case "error":
			writer.varint(message.call);
			writer.json(message.error);
			return;
		case "gone":
			writer.varint(message.hold);
			writer.json(message.error);
			return;
		case "revoke":
			writer.json(message.revocation);
			return;
		case "event":
			writer.varint(message.events.length);
			for (const { hold, member, at, value } of message.events) {
				writer.varint(hold);
				writer.varint(member);
				writer.varint(at);
				writer.part(value);
			}
			return;
		case "ack":
			// An event ack's count (the kind byte's flag says it follows); a state ack has no field.
			if (message.events !== undefined) writer.varint(message.events);
			return;
		case "closed":
		case "ping":
		case "pong":
			return;
	}
}

/** The kind's fields, read structurally; the envelope's types are checked by the message schema afterwards. */
function decodeFields(kind: (typeof KINDS)[number], reader: Reader): Message {
	// The message schema establishes the types of what is read here (JSON fields are checked by it).
	switch (kind) {
		case "hello": {
			const protocol = reader.varint();
			const incarnation = reader.uuid();
			const calls = reader.varint();
			return { kind, protocol, incarnation, ...(calls === 0 ? {} : { calls }) };
		}
		case "hold": {
			const hold = reader.varint();
			const type = reader.string();
			const version = reader.varint();
			const fingerprint = reader.fingerprint();
			const params = reader.part();
			const address = { kind: reader.string(), params: reader.json() };
			const flags = reader.byte();
			if (flags > (PRINCIPAL | INCARNATION | CHAIN | LIMIT | FOLLOWS | REBIND)) {
				throw new Error("binary: unknown hold flags");
			}
			// The optional fields set in place, in their order: no object per absent field to spread.
			const message: Writable<Extract<Message, { kind: "hold" }>> = {
				kind,
				hold,
				type,
				version,
				fingerprint,
				params,
				address,
			};
			if (flags & PRINCIPAL) message.principal = reader.json() as { kind: string };
			if (flags & INCARNATION) message.incarnation = reader.uuid();
			if (flags & CHAIN) message.chain = reader.list(readUuid);
			if (flags & LIMIT) message.limit = reader.varint();
			if (flags & FOLLOWS) message.follows = { members: reader.list(readVarint), n: reader.varint() };
			if (flags & REBIND) message.rebind = true;
			return message;
		}
		case "follow":
			return { kind, hold: reader.varint(), members: reader.list(readVarint), n: reader.varint() };
		case "release":
		case "loading":
			return { kind, hold: reader.varint() };
		case "retry":
			return { kind, hold: reader.varint(), hops: reader.varint() };
		case "call": {
			const message: Writable<Extract<Message, { kind: "call" }>> = {
				kind,
				call: reader.varint(),
				hold: reader.varint(),
				method: reader.varint(),
			};
			reader.payload(message, "args");
			return message;
		}
		case "abort":
			return { kind, call: reader.varint() };
		case "bound": {
			const holds = reader.list(readBoundEntry);
			return { kind, holds };
		}
		case "state": {
			const holds = reader.list(readStateEntry);
			return { kind, holds };
		}
		case "failed": {
			const hold = reader.varint();
			const cause = CAUSE_KINDS[reader.byte()];
			if (cause === undefined) throw new Error("binary: an unknown failure kind");
			// The schema check after decoding establishes the wire error.
			const error = reader.json() as Extract<Message, { kind: "error" }>["error"];
			const retryIn = reader.varint();
			const message: Writable<Extract<Message, { kind: "failed" }>> = { kind, hold, cause: { kind: cause, error } };
			if (retryIn !== 0) message.retryIn = retryIn - 1;
			return message;
		}
		case "result": {
			const message: Writable<Extract<Message, { kind: "result" }>> = { kind, call: reader.varint() };
			reader.payload(message, "value");
			return message;
		}
		case "error":
			return { kind, call: reader.varint(), error: reader.json() as Extract<Message, { kind: "error" }>["error"] };
		case "gone":
			return { kind, hold: reader.varint(), error: reader.json() as Extract<Message, { kind: "error" }>["error"] };
		case "revoke":
			return { kind, revocation: reader.json() };
		case "event": {
			const events = reader.list((reader) => ({
				hold: reader.varint(),
				member: reader.varint(),
				at: reader.varint(),
				value: reader.part(),
			}));
			return { kind, events };
		}
		case "ack":
		case "ping":
		case "pong":
			return { kind };
		case "closed":
			// Its origin is the kind byte's; 0 without one, which the message schema refuses.
			return { kind, origin: 0 };
	}
}

/** A message's fields, set while it is decoded. */
type Writable<T> = { -readonly [K in keyof T]: T[K] };

function readBoundEntry(reader: Reader): BoundEntry {
	const hold = reader.varint();
	const granted = reader.list(readVarint);
	const members = reader.list(readBoundMember);
	// The failure count times two, plus one when a follow set's number follows (ERNDL-1242).
	const flags = reader.varint();
	const failed = reader.failedEntries(Math.floor(flags / 2));
	if ((flags & 1) === 0) return { hold, granted, members, failed };
	return { hold, granted, members, failed, follows: reader.varint() };
}

function readBoundMember(reader: Reader): BoundEntry["members"][number] {
	return { member: reader.varint(), value: reader.part() };
}

function readStateEntry(reader: Reader): StateEntry {
	const hold = reader.varint();
	const members = reader.list(readStateMember);
	// The failure count times four, plus one when retirements follow, plus two when fresh members follow.
	const flags = reader.varint();
	const failed = reader.failedEntries(Math.floor(flags / 4));
	const retired = (flags & 1) === 0 ? NO_RETIRED : reader.list(readVarint);
	const fresh = (flags & 2) === 0 ? NO_FRESH : reader.list(readFreshMember);
	return { hold, members, failed, retired, fresh };
}

function readFreshMember(reader: Reader): FreshMember {
	return { member: reader.varint(), n: reader.varint() };
}

function readStateMember(reader: Reader): StateEntry["members"][number] {
	return { member: reader.varint(), ops: reader.part() };
}

/**
 * The writer of every encode, with its buffer (an encode runs no code that encodes): encoding into one buffer kept
 * across messages costs a message one right-sized copy, where a fresh zeroed buffer per message and its copy cost 2.5
 * KiB per held object (`hot-paths.ts`, case 1) and made an encode 3.5 times as slow. It keeps one buffer of at most
 * `KEPT` (16 KiB) and no message: a message past it gets a buffer of its own, which `finish` hands off or copies.
 */
const WRITER = new Writer();
