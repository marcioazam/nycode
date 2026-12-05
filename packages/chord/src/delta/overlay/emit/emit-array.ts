// Operations for an array node: the plan of removals, moves and inserts from its pieces, then overrides and dense regions.
import type { JsonValue } from "../../../json.ts";
import type { NonEmptyPath, Op, Path } from "../../index.ts";
import { MAX_DELTA_OPERATIONS } from "../../ops/delta-limits.ts";
import { arrayOverlay, entryValueAt } from "../arrays/array-overlay.ts";
import { locatePiece, piecesOf } from "../arrays/piece-tree.ts";
import { cloneStored } from "../clone.ts";
import { nodeBase, storedValue } from "../state/node-state.ts";
import type { ArrayPlan, InsertPiece, OverlayNode, Piece } from "../state/overlay-types.ts";
import { type DenseRegion, regionContaining } from "./dense-regions.ts";
import { emitChangedValue } from "./emit-object.ts";
import { findEntryIndex } from "./node-paths.ts";

/** Appends the operations of an array node: dense regions, structural edits, then overridden entries. */
export function emitArrayOperations(
	node: OverlayNode,
	path: Path,
	operations: Op[],
	denseRegions: readonly DenseRegion[] | undefined,
): void {
	const overlay = arrayOverlay(node);
	const base = nodeBase(node) as JsonValue[];
	if (denseRegions !== undefined) {
		for (const region of denseRegions) {
			if (operations.length > MAX_DELTA_OPERATIONS) return;
			operations.push(["p", path, region.start, region.length, cloneArrayRegion(node, region)]);
		}
	}
	if (overlay.structural) {
		const plan = buildArrayPlan(node);
		for (let index = 0; index < plan.removeRuns.length; index += 2) {
			if (operations.length > MAX_DELTA_OPERATIONS) return;
			operations.push(["p", path, plan.removeRuns[index]!, plan.removeRuns[index + 1]!, []]);
		}
		if (plan.permutation !== undefined) operations.push(["m", path, plan.permutation]);
		const pieces = piecesOf(overlay);
		for (let run = 0; run < plan.insertRuns.length; run += 3) {
			if (operations.length > MAX_DELTA_OPERATIONS) return;
			const logicalIndex = plan.insertRuns[run]!;
			const items: JsonValue[] = [];
			for (let pieceIndex = plan.insertRuns[run + 1]!; pieceIndex < plan.insertRuns[run + 2]!; pieceIndex++) {
				const piece = pieces[pieceIndex]! as InsertPiece;
				for (let offset = 0; offset < piece.length; offset++) {
					const sourceIndex = piece.start + piece.step * offset;
					items.push(cloneStored(entryValueAt(node, piece, sourceIndex), node.context));
				}
			}
			operations.push(["p", path, logicalIndex, 0, items]);
		}
	}
	for (const [baseIndex, valueIndex] of overlay.baseOverrides ?? []) {
		if (operations.length > MAX_DELTA_OPERATIONS) return;
		const index = findEntryIndex(overlay, 1, baseIndex, undefined);
		if (index === undefined || (denseRegions !== undefined && regionContaining(denseRegions, index))) continue;
		emitChangedValue(
			operations,
			[...path, index] as unknown as NonEmptyPath,
			base[baseIndex],
			cloneStored(storedValue(node.context, valueIndex), node.context),
		);
	}
}

function cloneArrayRegion(node: OverlayNode, region: DenseRegion): JsonValue[] {
	const overlay = arrayOverlay(node);
	const result: JsonValue[] = [];
	for (let index = region.start; index < region.start + region.length; index++) {
		const piece = locatePiece(overlay, index);
		const sourceIndex = piece.start + piece.step * overlay.locatedOffset;
		result.push(cloneStored(entryValueAt(node, piece, sourceIndex), node.context));
	}
	return result;
}

function buildArrayPlan(node: OverlayNode): ArrayPlan {
	const overlay = arrayOverlay(node);
	if (overlay.plan !== undefined) return overlay.plan;
	const base = nodeBase(node) as JsonValue[];
	const pieces = piecesOf(overlay);
	overlay.plan = orderedArrayPlan(base.length, pieces) ?? elementArrayPlan(base.length, pieces);
	return overlay.plan;
}

/**
 * The plan when the retained base elements keep their order, the common case of inserts and removals: computed from the
 * pieces alone, so appending to a long array costs no walk over its elements. `undefined` when base elements moved.
 */
function orderedArrayPlan(baseLength: number, pieces: readonly Piece[]): ArrayPlan | undefined {
	// Retained base ranges in piece order, `[first, last]` each; ordered means strictly ascending without overlap.
	const ranges: number[] = [];
	for (const piece of pieces) {
		if (piece.kind !== "base" || piece.length === 0) continue;
		if (piece.step !== 1 && piece.length > 1) return undefined;
		if (ranges.length > 0 && piece.start <= ranges[ranges.length - 1]!) return undefined;
		ranges.push(piece.start, piece.start + piece.length - 1);
	}
	// Unretained runs from the end backwards, as `start, length` pairs: after the last range, between ranges, before the first.
	const removeRuns: number[] = [];
	let end = baseLength;
	for (let index = ranges.length - 2; index >= -2; index -= 2) {
		const start = index >= 0 ? ranges[index + 1]! + 1 : 0;
		if (end > start) removeRuns.push(start, end - start);
		if (index >= 0) end = ranges[index]!;
	}
	return { removeRuns, permutation: undefined, insertRuns: insertRunsOf(pieces) };
}

/** The plan from a walk over every base element, for pieces that moved base elements. */
function elementArrayPlan(baseLength: number, pieces: readonly Piece[]): ArrayPlan {
	const retained = new Uint8Array(baseLength);
	const targetBase: number[] = [];
	for (const piece of pieces) {
		if (piece.kind !== "base") continue;
		for (let offset = 0; offset < piece.length; offset++) {
			const index = piece.start + piece.step * offset;
			retained[index] = 1;
			targetBase.push(index);
		}
	}
	const removeRuns: number[] = [];
	for (let end = baseLength; end > 0; ) {
		if (retained[end - 1] !== 0) {
			end -= 1;
			continue;
		}
		let start = end - 1;
		while (start > 0 && retained[start - 1] === 0) start -= 1;
		removeRuns.push(start, end - start);
		end = start;
	}
	const retainedBase: number[] = [];
	for (let index = 0; index < retained.length; index++) if (retained[index] !== 0) retainedBase.push(index);
	let permutation: number[] | undefined;
	if (targetBase.some((value, index) => value !== retainedBase[index])) {
		const positions = new Map(retainedBase.map((value, index) => [value, index]));
		permutation = targetBase.map((value) => positions.get(value)!);
	}
	return { removeRuns, permutation, insertRuns: insertRunsOf(pieces) };
}

/** Runs of consecutive insert pieces as `logical index, first piece, end piece` triples. */
function insertRunsOf(pieces: readonly Piece[]): number[] {
	const insertRuns: number[] = [];
	let logicalIndex = 0;
	for (let pieceIndex = 0; pieceIndex < pieces.length; ) {
		const piece = pieces[pieceIndex]!;
		if (piece.kind === "base") {
			logicalIndex += piece.length;
			pieceIndex += 1;
			continue;
		}
		const startPiece = pieceIndex;
		while (pieceIndex < pieces.length && pieces[pieceIndex]!.kind === "insert") {
			logicalIndex += pieces[pieceIndex]!.length;
			pieceIndex += 1;
		}
		insertRuns.push(logicalIndex - rangeLength(pieces, startPiece, pieceIndex), startPiece, pieceIndex);
	}
	return insertRuns;
}

function rangeLength(pieces: readonly Piece[], start: number, end: number): number {
	let length = 0;
	for (let index = start; index < end; index++) length += pieces[index]!.length;
	return length;
}
