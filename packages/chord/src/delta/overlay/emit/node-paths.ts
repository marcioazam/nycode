// Where a node sits in the final value: its path, and the logical index of an array entry given its source.
import type { Path } from "../../index.ts";
import { arrayOverlay, entryValueAt } from "../arrays/array-overlay.ts";
import { locatePiece, piecesOf } from "../arrays/piece-tree.ts";
import { nodeBase, nodeParent } from "../state/node-state.ts";
import { objectHas, objectValue } from "../state/object-entries.ts";
import type { ArrayOverlay, InsertSource, OverlayNode, ParentKind, PieceLocation } from "../state/overlay-types.ts";

/** The path of a node in the final value, or `undefined` when it no longer sits there. */
export function resolvePath(node: OverlayNode): Path | undefined {
	if (node.preparedPath !== undefined) return node.preparedPath;
	const parent = nodeParent(node);
	if (parent === undefined) {
		node.preparedPath = [];
		return node.preparedPath;
	}
	const parentPath = resolvePath(parent);
	if (parentPath === undefined) return undefined;
	if (node.parentKind === 0) {
		const key = node.parentKey as string;
		if (!objectHas(parent, key) || objectValue(parent, key) !== nodeBase(node)) return undefined;
		node.preparedPath = [...parentPath, key];
		return node.preparedPath;
	}
	const overlay = arrayOverlay(parent);
	const index = findEntryIndex(overlay, node.parentKind, node.parentKey as number, node.parentSource);
	if (index === undefined) return undefined;
	const piece = locatePiece(overlay, index);
	if (entryValueAt(parent, piece, node.parentKey as number) !== nodeBase(node)) return undefined;
	node.preparedPath = [...parentPath, index];
	return node.preparedPath;
}

function ensurePieceLocations(overlay: ArrayOverlay): void {
	if (overlay.baseLocations !== undefined) return;
	overlay.baseLocations = [];
	overlay.insertLocations = new Map();
	let logicalStart = 0;
	for (const piece of piecesOf(overlay)) {
		const last = piece.start + piece.step * (piece.length - 1);
		const location = {
			piece,
			logicalStart,
			minimum: Math.min(piece.start, last),
			maximum: Math.max(piece.start, last),
		};
		if (piece.kind === "base") overlay.baseLocations.push(location);
		else {
			let locations = overlay.insertLocations.get(piece.source);
			if (locations === undefined) {
				locations = [];
				overlay.insertLocations.set(piece.source, locations);
			}
			locations.push(location);
		}
		logicalStart += piece.length;
	}
	const byMinimum = (left: PieceLocation, right: PieceLocation): number => left.minimum - right.minimum;
	overlay.baseLocations.sort(byMinimum);
	for (const locations of overlay.insertLocations.values()) locations.sort(byMinimum);
}

/** The logical index of the entry a source index ended up at, or `undefined` if it was removed. */
export function findEntryIndex(
	overlay: ArrayOverlay,
	kind: ParentKind,
	sourceIndex: number,
	source: InsertSource | undefined,
): number | undefined {
	if (kind === 1 && !overlay.structural) return sourceIndex;
	ensurePieceLocations(overlay);
	const locations = kind === 1 ? overlay.baseLocations! : overlay.insertLocations!.get(source!);
	if (locations === undefined) return undefined;
	let low = 0;
	let high = locations.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (locations[middle]!.minimum <= sourceIndex) low = middle + 1;
		else high = middle;
	}
	const location = locations[low - 1];
	if (location === undefined || sourceIndex > location.maximum) return undefined;
	const offset = (sourceIndex - location.piece.start) / location.piece.step;
	return offset >= 0 && offset < location.piece.length ? location.logicalStart + offset : undefined;
}
