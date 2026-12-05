// The binary wire format's constants (2b): the kinds by their byte, the kind byte's flags (an origin, a trace
// carrier, the third flag a `call`'s old-work flag or an event `ack`), the payload's flags and a hold's optional
// field bits, shared by the codec's writer, reader and field coding.

/** Kinds by their byte. */
export const KINDS = [
	"hello",
	"hold",
	"release",
	"call",
	"abort",
	"bound",
	"state",
	"failed",
	"result",
	"error",
	"gone",
	"retry",
	"loading",
	"ack",
	"closed",
	"ping",
	"pong",
	"revoke",
	"event",
	"follow",
] as const;

/** The byte of each kind. */
export const KIND_BYTES = new Map<string, number>(KINDS.map((kind, byte) => [kind, byte]));

/** The kind byte's flag for an origin. */
export const ORIGIN = 0x80;

/** The kind byte's flag for a trace carrier (a `hold`'s or `call`'s; the message schema refuses it elsewhere). */
export const TRACE = 0x40;

/**
 * The kind byte's third flag: on a `call`, old work of a reload (`call.old`); on an `ack`, an event ack, its count
 * following (so a state ack stays one byte); another kind with it is unknown.
 */
export const OLD = 0x20;

/** A payload's flags: present, and carrying byte segments. */
export const PRESENT = 1;

export const SEGMENTS = 2;

/** A hold's optional fields, one bit each. */
export const PRINCIPAL = 1;

export const INCARNATION = 2;

export const CHAIN = 4;

export const LIMIT = 8;

/** A hold's flag: its follow set follows (ERNDL-1242: the followed members its consumer follows, and the set's number). */
export const FOLLOWS = 16;

/** A hold's flag: a relay's re-hold of a hold that had its first `bound`, bound as a push (`hold.rebind`). */
export const REBIND = 32;

/** A part's length prefix is its length doubled, plus one when the part is deflated. */
export const DEFLATED = 1;
