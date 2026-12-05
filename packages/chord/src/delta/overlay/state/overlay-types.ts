// Shapes of the draft overlay (nodes, contexts, piece trees) and the sentinels and limits they share.
// A `!` on `context.bases` or `context.stored`, or on one of their entries, in the overlay modules rests on one invariant: they
// are set when the context is created and dropped only when it is released, and every entry point asserts it readable first.
import type { JsonValue } from "../../../json.ts";
import type { Op, Path } from "../../index.ts";
import type { CompetitorRegistry } from "../competitors.ts";

type Primitive = null | boolean | number | string;
/** A JSON array or object. */
export type Container = JsonValue[] | Record<string, JsonValue>;
/** A value held by a context: a JSON value. */
export type Stored = JsonValue;
/** A primitive kept inline, or the index of a container in the context's stored list. */
export type StoredRef = Primitive | { index: number };
type Status = "open" | "prepared" | "consumed" | "aborted" | "stale";
/** The shared status of a context and the `Prepared` made from it. */
export type StatusCell = { value: Status };

/** The stored references of one inserted run; pieces of one source share it. */
export type InsertSource = { refs: StoredRef[] };
/** How a node hangs from its parent: object key, base-array entry or inserted-array entry. */
export type ParentKind = 0 | 1 | 2; // object, base-array entry, inserted-array entry

type BasePiece = { kind: "base"; start: number; length: number; step: 1 | -1 };
/** A run of inserted entries, read from `source.refs` by `start` and `step`. */
export type InsertPiece = { kind: "insert"; source: InsertSource; start: number; length: number; step: 1 | -1 };
/** A run of base or inserted entries of an array, in logical order. */
export type Piece = BasePiece | InsertPiece;

/** A treap node holding one piece, with the entry count of its subtree. */
export type PieceNode = {
	piece: Piece;
	left: PieceNode | undefined;
	right: PieceNode | undefined;
	priority: number;
	elements: number;
};

/** Where a piece sits in logical order and the range of source indices it covers. */
export type PieceLocation = { piece: Piece; logicalStart: number; minimum: number; maximum: number };

/** Removal runs, an optional permutation and insert runs that turn the base array into the overlay. */
export type ArrayPlan = {
	removeRuns: number[];
	permutation: number[] | undefined;
	insertRuns: number[];
};

/** The edits of one array node: its piece tree, per-entry overrides and the caches derived from them. */
export type ArrayOverlay = {
	root: PieceNode | undefined;
	pieces: Piece[] | undefined;
	baseOverrides: Map<number, StoredRef> | undefined;
	insertOverrides: Map<InsertSource, Map<number, StoredRef>> | undefined;
	structural: boolean;
	generation: number;
	plan: ArrayPlan | undefined;
	seed: number;
	locatedOffset: number;
	baseLocations: PieceLocation[] | undefined;
	insertLocations: Map<InsertSource, PieceLocation[]> | undefined;
};

/** The `| undefined` fields are cleared by assigning `undefined`, not `delete`, which would change the node's shape. */
export type OverlayNode = {
	context: OverlayContext;
	baseIndex: number;
	parentIndex: number;
	parentKind: ParentKind;
	parentKey: string | number;
	parentSource?: InsertSource | undefined;
	parentPlacement: boolean;
	target: object;
	proxy: object;
	writeKey?: string | undefined;
	writeValue?: StoredRef | undefined;
	writes?: Map<string, StoredRef> | undefined;
	deleteKey?: string | undefined;
	deletes?: Set<string> | undefined;
	readded?: Set<string> | undefined;
	/**
	 * Keys whose only changes in this transaction are `appendText()` calls, with the text appended so far. `prepare()`
	 * records each as one append op without comparing the old and new strings.
	 */
	appends?: Map<string, string>;
	array?: ArrayOverlay | undefined;
	dirty?: boolean;
	subtreeDirty?: boolean | undefined;
	preparedPath?: Path | undefined;
};

/** Everything one draft, or one replacement, owns until it is prepared, aborted or released. */
export type OverlayContext = {
	owner: object;
	competitors: WeakRef<CompetitorRegistry>;
	baseRevision: number;
	status: StatusCell;
	root: OverlayNode | undefined;
	bases: Container[] | undefined;
	stored: Container[] | undefined;
	dirty: OverlayNode[];
	nodes: OverlayNode[];
	rawNodes: WeakMap<object, OverlayNode> | undefined;
	ops: Op[] | undefined;
	replacement: boolean;
	replacementNoop: boolean;
	baseValue: object | undefined;
	overlayReleased: boolean;
	simpleObjectMaterialization: boolean;
	registryRef: WeakRef<OverlayContext> | undefined;
	/** The proxy handler of every node of this context: set at creation so node creation needs no import of it. */
	handler: ProxyHandler<object>;
};

/** Hidden key that reads the overlay node back from a draft target. */
export const NODE = Symbol("chord.delta.overlay.node");

/** Empty stand-in for every target, proxy and stored value dropped when a context is released. */
export const RELEASED: Record<string, JsonValue> = {};
