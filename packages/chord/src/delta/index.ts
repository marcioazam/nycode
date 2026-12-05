// chord/delta: immutable revision tracking and operations over plain JSON.
//
// Depends on nothing else in the harness. Session storage, the runtime and the facet host consume it; keep the
// arrows pointing that way. This file holds the op vocabulary; the code lives in `ops/` (paths, validation,
// applying, the wire codec) and next to it (tracker, diff, pending queue).
import type { JsonValue } from "../json.ts";

export type { JsonValue } from "../json.ts";

/** One step of a path: an object key or an array index. */
export type Seg = string | number;
/** A location in a JSON value, from the root. */
export type Path = readonly Seg[];
/** A path below the root. */
export type NonEmptyPath = readonly [Seg, ...Seg[]];

/** A path inline, or an id assigned by the encoder on second use. */
export type PathRef<P extends Path = Path> = P | number;

/**
 * Tuples are the form — in memory, on the wire, on disk.
 *
 * `r` is the ONLY op that replaces a whole value. `s`/`d`/`a`/`t` cannot target
 * the root: the type forbids it. `p` and `m` may, because a tracked value can
 * itself be an array. Operation shape is not canonical: an array may be emptied by either
 * a replacement or a root splice.
 *
 * `Op` knows nothing about the path dictionary. Interning, id references and
 * omitted paths live in `WireOp` and exist only between `encode` and `decode`.
 */
export type Op =
	| readonly ["r", JsonValue]
	| readonly ["s", NonEmptyPath, JsonValue]
	| readonly ["d", NonEmptyPath]
	| readonly ["a", NonEmptyPath, string]
	| readonly ["t", NonEmptyPath, number]
	| readonly ["p", Path, number, number, JsonValue[]]
	/** Reorder an array in place: `new[i] = old[permutation[i]]`. */
	| readonly ["m", Path, number[]];

/**
 * What crosses a boundary. Adds two compressions and nothing else:
 *
 *   ["#", id, path]    defines an id, emitted on a path's SECOND use
 *   a numeric PathRef  references a previously defined id
 *   a shortened tuple  reuses the previous op's path; arity disambiguates
 *
 * ["r", value] carries no path, so it encodes to itself — which is why isBase
 * works unchanged on either vocabulary.
 */
export type WireOp =
	| readonly ["r", JsonValue]
	| readonly ["s", PathRef<NonEmptyPath>, JsonValue]
	| readonly ["s", JsonValue]
	| readonly ["d", PathRef<NonEmptyPath>]
	| readonly ["d"]
	| readonly ["a", PathRef<NonEmptyPath>, string]
	| readonly ["a", string]
	| readonly ["t", PathRef<NonEmptyPath>, number]
	| readonly ["t", number]
	| readonly ["p", PathRef, number, number, JsonValue[]]
	| readonly ["p", number, number, JsonValue[]]
	| readonly ["m", PathRef, number[]]
	| readonly ["m", number[]]
	| readonly ["#", number, Path];

// ─── Classification ──────────────────────────────────────────────────────────

/** True for the op that replaces a whole value. */
export const isReplace = (op: Op | WireOp): boolean => op[0] === "r";

/**
 * A batch begins with a replacement. Flush guarantees `r` is at index 0 or absent,
 * so this is exact rather than a heuristic.
 */
export const isBase = (ops: readonly (Op | WireOp)[]): boolean => ops.length > 0 && ops[0]![0] === "r";

/** `op`, made on a value, as the op on that value at `path` inside a larger one: a replacement becomes a set there. */
export function opAt(path: NonEmptyPath, op: Op): Op {
	switch (op[0]) {
		case "r":
			return ["s", path, op[1]];
		case "s":
			return ["s", [...path, ...op[1]], op[2]];
		case "d":
			return ["d", [...path, ...op[1]]];
		case "a":
			return ["a", [...path, ...op[1]], op[2]];
		case "t":
			return ["t", [...path, ...op[1]], op[2]];
		case "p":
			return ["p", [...path, ...op[1]], op[2], op[3], op[4]];
		case "m":
			return ["m", [...path, ...op[1]], op[2]];
	}
}

// ─── Code, by concern ────────────────────────────────────────────────────────

export { diffRevisions } from "./diff.ts";
export type { Draft } from "./draft.ts";
export { apply, applyImmutable, applyImmutableBatches } from "./ops/apply.ts";
export { type Decoder, decoder, type Encoder, encoder } from "./ops/codec.ts";
export { assertSafePath, PathError, RESERVED_SEGMENTS, UnsafePathError } from "./ops/path-safety.ts";
export { overlap, ownedSlice } from "./ops/text.ts";
export { assertValidOp, assertValidWireOp } from "./ops/validate.ts";
export { PendingOps, type PendingTake } from "./pending.ts";
export { appendText, type Change, type Prepared, type StringKeys, type Tracker, track } from "./tracker.ts";
