// The array overlay of a node and the entry values it resolves: base, inserted or overridden.
import type { JsonValue } from "../../../json.ts";
import { nodeBase, storedValue } from "../state/node-state.ts";
import type { ArrayOverlay, InsertSource, OverlayNode, Piece, Stored, StoredRef } from "../state/overlay-types.ts";
import { createPieceNode } from "./piece-tree.ts";

/** The array overlay of a node, created on first use. */
export function arrayOverlay(node: OverlayNode): ArrayOverlay {
	if (node.array !== undefined) return node.array;
	const base = nodeBase(node) as JsonValue[];
	const overlay: ArrayOverlay = {
		root: undefined,
		pieces: undefined,
		baseOverrides: undefined,
		insertOverrides: undefined,
		structural: false,
		generation: 0,
		plan: undefined,
		seed: 0x9e3779b9,
		locatedOffset: 0,
		baseLocations: undefined,
		insertLocations: undefined,
	};
	if (base.length > 0)
		overlay.root = createPieceNode(overlay, { kind: "base", start: 0, length: base.length, step: 1 });
	node.array = overlay;
	return overlay;
}

/** The map of overridden base entries, created on first write. */
export function baseOverridesForWrite(overlay: ArrayOverlay): Map<number, StoredRef> {
	if (overlay.baseOverrides === undefined) overlay.baseOverrides = new Map();
	return overlay.baseOverrides;
}

/** The per-source maps of overridden inserted entries, created on first write. */
export function insertOverridesForWrite(overlay: ArrayOverlay): Map<InsertSource, Map<number, StoredRef>> {
	if (overlay.insertOverrides === undefined) overlay.insertOverrides = new Map();
	return overlay.insertOverrides;
}

/** The value of the entry a piece maps `sourceIndex` to: override, else base or inserted. */
export function entryValueAt(node: OverlayNode, piece: Piece, sourceIndex: number): Stored {
	const overlay = arrayOverlay(node);
	if (piece.kind === "base") {
		const valueIndex = overlay.baseOverrides?.get(sourceIndex);
		return valueIndex === undefined
			? (nodeBase(node) as JsonValue[])[sourceIndex]!
			: storedValue(node.context, valueIndex);
	}
	const overrides = overlay.insertOverrides?.get(piece.source);
	const reference = overrides?.has(sourceIndex) ? overrides.get(sourceIndex)! : piece.source.refs[sourceIndex]!;
	return storedValue(node.context, reference);
}

/** True if the entry at `sourceIndex` of the piece was overridden. */
export function hasEntryOverrideAt(overlay: ArrayOverlay, piece: Piece, sourceIndex: number): boolean {
	return piece.kind === "base"
		? (overlay.baseOverrides?.has(sourceIndex) ?? false)
		: (overlay.insertOverrides?.get(piece.source)?.has(sourceIndex) ?? false);
}
