// Array.prototype.sort over an overlay: sorts the entries by token, keeps overrides, and deduplicates after a structural comparator.
import type { JsonValue } from "../../../json.ts";
import { clonePlacementStored } from "../clone.ts";
import { createNode } from "../node-factory.ts";
import {
	isContainer,
	markDirty,
	nodeBase,
	releaseStoredValue,
	replaceStoredValue,
	storedValue,
	storeValue,
} from "../state/node-state.ts";
import type { ArrayOverlay, InsertPiece, InsertSource, OverlayNode, Piece, Stored } from "../state/overlay-types.ts";
import { insertPiece, replacePieceRange } from "./array-edit.ts";
import { arrayOverlay, baseOverridesForWrite, entryValueAt, insertOverridesForWrite } from "./array-overlay.ts";
import { arrayLength, locatePiece, piecesOf, replaceAllPieces } from "./piece-tree.ts";

/** Sorts the entries of the array node by `comparator` (default string order), keeping each entry's overrides. */
export function sortArray(node: OverlayNode, comparator: unknown): void {
	const overlay = arrayOverlay(node);
	const insertedSources: InsertSource[] = [];
	const insertedIndices: number[] = [];
	const insertedValues: unknown[] = [];
	const baseValues: unknown[] = new Array((nodeBase(node) as JsonValue[]).length);
	const order: number[] = [];
	for (const piece of piecesOf(overlay)) {
		for (let offset = 0; offset < piece.length; offset++) {
			const sourceIndex = piece.start + piece.step * offset;
			if (piece.kind === "base") {
				order.push(sourceIndex);
				baseValues[sourceIndex] = publicSortValue(node, sourceIndex, insertedSources, insertedIndices);
			} else {
				insertedSources.push(piece.source);
				insertedIndices.push(sourceIndex);
				const token = -insertedSources.length;
				order.push(token);
				insertedValues.push(publicSortValue(node, token, insertedSources, insertedIndices));
			}
		}
	}
	const baseSnapshot = new Map<number, Stored>();
	for (const [index, valueIndex] of overlay.baseOverrides ?? [])
		baseSnapshot.set(index, storedValue(node.context, valueIndex));
	const insertSnapshots = new Map<InsertSource, Map<number, Stored>>();
	for (const [source, overrides] of overlay.insertOverrides ?? []) {
		const snapshot = new Map<number, Stored>();
		for (const [index, valueIndex] of overrides) snapshot.set(index, storedValue(node.context, valueIndex));
		insertSnapshots.set(source, snapshot);
	}
	const generation = overlay.generation;
	order.sort((left, right) => {
		const leftValue = left < 0 ? insertedValues[-left - 1] : baseValues[left];
		const rightValue = right < 0 ? insertedValues[-right - 1] : baseValues[right];
		if (typeof comparator === "function") return Number(comparator(leftValue, rightValue));
		const a = String(leftValue);
		const b = String(rightValue);
		return a < b ? -1 : a > b ? 1 : 0;
	});
	if (
		baseSnapshot.size > 0 ||
		insertSnapshots.size > 0 ||
		(overlay.baseOverrides?.size ?? 0) > 0 ||
		(overlay.insertOverrides?.size ?? 0) > 0
	) {
		for (const token of order) {
			restoreSortOverride(node, token, insertedSources, insertedIndices, baseSnapshot, insertSnapshots);
		}
	}
	const comparatorWasStructural = overlay.generation !== generation;
	const currentLength = arrayLength(overlay);
	const samePrefix =
		currentLength >= order.length &&
		order.every((token, index) => sameSortTokenAt(overlay, index, token, insertedSources, insertedIndices));
	if (!samePrefix) {
		replacePieceRange(
			node,
			0,
			Math.min(order.length, currentLength),
			piecesFromSortOrder(order, insertedSources, insertedIndices),
		);
	}
	if (comparatorWasStructural) deduplicateArrayEntries(node);
}

function sortTokenSource(token: number, sources: readonly InsertSource[]): InsertSource | undefined {
	return token < 0 ? sources[-token - 1] : undefined;
}

function sortTokenIndex(token: number, indices: readonly number[]): number {
	return token < 0 ? indices[-token - 1]! : token;
}

function publicSortValue(
	node: OverlayNode,
	token: number,
	sources: readonly InsertSource[],
	indices: readonly number[],
): unknown {
	const overlay = arrayOverlay(node);
	const source = sortTokenSource(token, sources);
	const sourceIndex = sortTokenIndex(token, indices);
	const overrideIndex =
		source === undefined
			? overlay.baseOverrides?.get(sourceIndex)
			: overlay.insertOverrides?.get(source)?.get(sourceIndex);
	const value =
		overrideIndex !== undefined
			? storedValue(node.context, overrideIndex)
			: source === undefined
				? (nodeBase(node) as JsonValue[])[sourceIndex]!
				: storedValue(node.context, source.refs[sourceIndex]!);
	if (!isContainer(value)) return value;
	return createNode(
		node.context,
		value,
		node,
		source === undefined ? 1 : 2,
		sourceIndex,
		source,
		source !== undefined || (overlay.baseOverrides?.has(sourceIndex) ?? false),
	).proxy;
}

function restoreSortOverride(
	node: OverlayNode,
	token: number,
	sources: readonly InsertSource[],
	indices: readonly number[],
	baseSnapshot: ReadonlyMap<number, Stored>,
	insertSnapshots: ReadonlyMap<InsertSource, ReadonlyMap<number, Stored>>,
): void {
	const overlay = arrayOverlay(node);
	const source = sortTokenSource(token, sources);
	const sourceIndex = sortTokenIndex(token, indices);
	if (source === undefined) {
		const existingIndex = overlay.baseOverrides?.get(sourceIndex);
		const snapshotValue = baseSnapshot.get(sourceIndex);
		if (snapshotValue !== undefined) {
			if (existingIndex === undefined)
				baseOverridesForWrite(overlay).set(sourceIndex, storeValue(node.context, snapshotValue));
			else overlay.baseOverrides!.set(sourceIndex, replaceStoredValue(node.context, existingIndex, snapshotValue));
		} else {
			if (existingIndex !== undefined) releaseStoredValue(node.context, existingIndex);
			overlay.baseOverrides?.delete(sourceIndex);
		}
		return;
	}
	let overrides = overlay.insertOverrides?.get(source);
	const existingIndex = overrides?.get(sourceIndex);
	const snapshotValue = insertSnapshots.get(source)?.get(sourceIndex);
	if (snapshotValue !== undefined) {
		if (overrides === undefined) {
			overrides = new Map();
			insertOverridesForWrite(overlay).set(source, overrides);
		}
		if (existingIndex === undefined) overrides.set(sourceIndex, storeValue(node.context, snapshotValue));
		else overrides.set(sourceIndex, replaceStoredValue(node.context, existingIndex, snapshotValue));
	} else {
		if (existingIndex !== undefined) releaseStoredValue(node.context, existingIndex);
		overrides?.delete(sourceIndex);
		if (overrides?.size === 0) overlay.insertOverrides?.delete(source);
	}
}

function sameSortTokenAt(
	overlay: ArrayOverlay,
	logicalIndex: number,
	token: number,
	sources: readonly InsertSource[],
	indices: readonly number[],
): boolean {
	const piece = locatePiece(overlay, logicalIndex);
	const sourceIndex = piece.start + piece.step * overlay.locatedOffset;
	const tokenSource = sortTokenSource(token, sources);
	return (
		sourceIndex === sortTokenIndex(token, indices) &&
		((piece.kind === "base" && tokenSource === undefined) ||
			(piece.kind === "insert" && piece.source === tokenSource))
	);
}

function deduplicateArrayEntries(node: OverlayNode): void {
	const overlay = arrayOverlay(node);
	const seenBase = new Set<number>();
	const seenInsert = new Map<InsertSource, Set<number>>();
	const next: Piece[] = [];
	let duplicated = false;
	for (const piece of piecesOf(overlay)) {
		for (let offset = 0; offset < piece.length; offset++) {
			const sourceIndex = piece.start + piece.step * offset;
			let seen: boolean;
			if (piece.kind === "base") {
				seen = seenBase.has(sourceIndex);
				seenBase.add(sourceIndex);
			} else {
				let indices = seenInsert.get(piece.source);
				if (indices === undefined) {
					indices = new Set();
					seenInsert.set(piece.source, indices);
				}
				seen = indices.has(sourceIndex);
				indices.add(sourceIndex);
			}
			if (seen) {
				duplicated = true;
				appendMergedPiece(
					next,
					insertPiece(node, [clonePlacementStored(entryValueAt(node, piece, sourceIndex), node.context)])[0]!,
				);
			} else appendMergedPiece(next, singletonPiece(piece, sourceIndex));
		}
	}
	if (!duplicated) return;
	replaceAllPieces(overlay, next);
	overlay.structural = true;
	overlay.generation += 1;
	overlay.plan = undefined;
	markDirty(node);
}

function piecesFromSortOrder(
	order: readonly number[],
	sources: readonly InsertSource[],
	indices: readonly number[],
): Piece[] {
	const pieces: Piece[] = [];
	for (const token of order) {
		const source = token < 0 ? sources[-token - 1] : undefined;
		const sourceIndex = token < 0 ? indices[-token - 1]! : token;
		const previous = pieces.at(-1);
		const sameSource =
			previous !== undefined &&
			((source === undefined && previous.kind === "base") ||
				(source !== undefined && previous.kind === "insert" && previous.source === source));
		if (previous !== undefined && sameSource) {
			if (previous.length === 1) {
				const step = sourceIndex - previous.start;
				if (step === 1 || step === -1) {
					previous.step = step;
					previous.length = 2;
					continue;
				}
			} else if (previous.start + previous.step * previous.length === sourceIndex) {
				previous.length += 1;
				continue;
			}
		}
		pieces.push(
			source === undefined
				? { kind: "base", start: sourceIndex, length: 1, step: 1 }
				: { kind: "insert", source, start: sourceIndex, length: 1, step: 1 },
		);
	}
	return pieces;
}

function appendMergedPiece(pieces: Piece[], piece: Piece): void {
	const previous = pieces.at(-1);
	const sameSource =
		previous !== undefined &&
		previous.kind === piece.kind &&
		(previous.kind === "base" || previous.source === (piece as InsertPiece).source);
	if (previous !== undefined && sameSource && previous.length === 1 && piece.length === 1) {
		const step = piece.start - previous.start;
		if (step === 1 || step === -1) {
			previous.step = step;
			previous.length = 2;
			return;
		}
	}
	if (
		previous !== undefined &&
		sameSource &&
		previous.step === piece.step &&
		previous.start + previous.step * previous.length === piece.start
	) {
		previous.length += piece.length;
	} else pieces.push(piece);
}

function singletonPiece(piece: Piece, sourceIndex: number): Piece {
	return piece.kind === "base"
		? { kind: "base", start: sourceIndex, length: 1, step: 1 }
		: { kind: "insert", source: piece.source, start: sourceIndex, length: 1, step: 1 };
}
