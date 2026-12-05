// Edits of an array overlay: replacing a range of pieces, inserting entries, and setting an index or the length.
import type { JsonValue } from "../../../json.ts";
import { clonePlacement } from "../clone.ts";
import {
	isContainer,
	markDirty,
	nodeBase,
	releaseStoredValue,
	replaceStoredValue,
	storedValue,
	storeValue,
} from "../state/node-state.ts";
import type { InsertPiece, OverlayNode, Piece, Stored, StoredRef } from "../state/overlay-types.ts";
import { arrayOverlay, baseOverridesForWrite, entryValueAt, insertOverridesForWrite } from "./array-overlay.ts";
import {
	arrayLength,
	extendRightmostPiece,
	invalidatePieceCaches,
	joinNormalized,
	locatePiece,
	rightmostPieceNode,
	splitPieceTree,
	treeFromPieces,
} from "./piece-tree.ts";

/** Replaces `remove` entries from `index` with the inserted pieces, appending in place when it extends the tail run. */
export function replacePieceRange(node: OverlayNode, index: number, remove: number, inserted: Piece[]): void {
	if (remove === 0 && inserted.length === 0) return;
	const overlay = arrayOverlay(node);
	if (remove === 0 && index === arrayLength(overlay) && inserted.length === 1 && overlay.root !== undefined) {
		const addition = inserted[0]!;
		const tail = rightmostPieceNode(overlay.root).piece;
		if (
			addition.kind === "insert" &&
			tail.kind === "insert" &&
			tail.step === 1 &&
			tail.start + tail.length === tail.source.refs.length
		) {
			for (let offset = 0; offset < addition.length; offset++) {
				tail.source.refs.push(addition.source.refs[addition.start + offset]!);
			}
			extendRightmostPiece(overlay.root, addition.length);
			invalidatePieceCaches(overlay);
			overlay.structural = true;
			overlay.generation += 1;
			markDirty(node);
			return;
		}
	}
	const [left, rest] = splitPieceTree(overlay, overlay.root, index);
	const [, right] = splitPieceTree(overlay, rest, remove);
	const middle = treeFromPieces(overlay, inserted);
	overlay.root = joinNormalized(overlay, joinNormalized(overlay, left, middle), right);
	invalidatePieceCaches(overlay);
	overlay.structural = true;
	overlay.generation += 1;
	markDirty(node);
}

/** One insert piece for `items` (from `start`), each stored as given. */
export function insertPiece(node: OverlayNode, items: Stored[], start = 0): InsertPiece[] {
	if (items.length === start) return [];
	const refs: StoredRef[] = [];
	for (let index = start; index < items.length; index++) refs.push(storeValue(node.context, items[index]!));
	return [{ kind: "insert", source: { refs }, start: 0, length: refs.length, step: 1 }];
}

/** One insert piece for the values of a mutator call, each copied and stored; a failure leaves the store as it was. */
export function insertPlacementPiece(node: OverlayNode, values: unknown[], start = 0): InsertPiece[] {
	if (values.length === start) return [];
	const storedLength = node.context.stored?.length ?? 0;
	try {
		for (let index = start; index < values.length; index++)
			values[index] = storeValue(node.context, clonePlacement(values[index]));
	} catch (error) {
		if (node.context.stored !== undefined) node.context.stored.length = storedLength;
		throw error;
	}
	return [
		{
			kind: "insert",
			source: { refs: values as StoredRef[] },
			start,
			length: values.length - start,
			step: 1,
		},
	];
}

/** Sets one entry, or appends at `length`, recording an override instead of a piece edit when the entry exists. */
export function setArrayIndex(node: OverlayNode, index: number, stored: Stored): void {
	const overlay = arrayOverlay(node);
	const length = arrayLength(overlay);
	if (index === length) {
		replacePieceRange(node, length, 0, insertPiece(node, [stored]));
		return;
	}
	const piece = locatePiece(overlay, index);
	const sourceIndex = piece.start + piece.step * overlay.locatedOffset;
	const current = entryValueAt(node, piece, sourceIndex);
	if (!isContainer(stored) && current === stored) return;
	if (piece.kind === "base") {
		const existingIndex = overlay.baseOverrides?.get(sourceIndex);
		if (!isContainer(stored) && stored === (nodeBase(node) as JsonValue[])[sourceIndex]) {
			if (existingIndex !== undefined) releaseStoredValue(node.context, existingIndex);
			overlay.baseOverrides?.delete(sourceIndex);
		} else if (existingIndex === undefined) {
			baseOverridesForWrite(overlay).set(sourceIndex, storeValue(node.context, stored));
		} else overlay.baseOverrides!.set(sourceIndex, replaceStoredValue(node.context, existingIndex, stored));
	} else {
		let overrides = overlay.insertOverrides?.get(piece.source);
		const existingIndex = overrides?.get(sourceIndex);
		if (!isContainer(stored) && stored === storedValue(node.context, piece.source.refs[sourceIndex]!)) {
			if (existingIndex !== undefined) releaseStoredValue(node.context, existingIndex);
			overrides?.delete(sourceIndex);
			if (overrides?.size === 0) overlay.insertOverrides?.delete(piece.source);
		} else {
			if (overrides === undefined) {
				overrides = new Map();
				insertOverridesForWrite(overlay).set(piece.source, overrides);
			}
			if (existingIndex === undefined) overrides.set(sourceIndex, storeValue(node.context, stored));
			else overrides.set(sourceIndex, replaceStoredValue(node.context, existingIndex, stored));
		}
	}
	markDirty(node);
}

/** Truncates, or pads with `null`, to a new length. */
export function setArrayLength(node: OverlayNode, next: number): void {
	const current = arrayLength(arrayOverlay(node));
	if (next === current) return;
	if (next < current) replacePieceRange(node, next, current - next, []);
	else
		replacePieceRange(
			node,
			current,
			0,
			insertPiece(
				node,
				Array.from({ length: next - current }, () => null),
			),
		);
}
