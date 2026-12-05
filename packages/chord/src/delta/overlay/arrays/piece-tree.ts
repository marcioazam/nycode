// The piece tree of an array overlay: a treap of base and inserted ranges, with the pieces cached from it.
import type { ArrayOverlay, InsertPiece, Piece, PieceNode } from "../state/overlay-types.ts";

function nextPiecePriority(overlay: ArrayOverlay): number {
	let value = overlay.seed;
	value ^= value << 13;
	value ^= value >>> 17;
	value ^= value << 5;
	overlay.seed = value >>> 0;
	return overlay.seed;
}

function treeElements(node: PieceNode | undefined): number {
	return node?.elements ?? 0;
}

function updatePieceNode(node: PieceNode): void {
	node.elements = treeElements(node.left) + node.piece.length + treeElements(node.right);
}

/** A treap node for `piece` with a pseudo-random priority drawn from the overlay's seed. */
export function createPieceNode(overlay: ArrayOverlay, piece: Piece): PieceNode {
	return { piece, left: undefined, right: undefined, priority: nextPiecePriority(overlay), elements: piece.length };
}

function mergePieceTrees(left: PieceNode | undefined, right: PieceNode | undefined): PieceNode | undefined {
	if (left === undefined) return right;
	if (right === undefined) return left;
	if (left.priority >= right.priority) {
		left.right = mergePieceTrees(left.right, right);
		updatePieceNode(left);
		return left;
	}
	right.left = mergePieceTrees(left, right.left);
	updatePieceNode(right);
	return right;
}

/** Splits a tree at a logical index, cutting a piece in two when the index falls inside it. */
export function splitPieceTree(
	overlay: ArrayOverlay,
	root: PieceNode | undefined,
	index: number,
): [PieceNode | undefined, PieceNode | undefined] {
	if (root === undefined) return [undefined, undefined];
	const leftLength = treeElements(root.left);
	if (index < leftLength) {
		const [left, right] = splitPieceTree(overlay, root.left, index);
		root.left = right;
		updatePieceNode(root);
		return [left, root];
	}
	const pieceEnd = leftLength + root.piece.length;
	if (index > pieceEnd) {
		const [left, right] = splitPieceTree(overlay, root.right, index - pieceEnd);
		root.right = left;
		updatePieceNode(root);
		return [root, right];
	}
	if (index === leftLength) {
		const left = root.left;
		root.left = undefined;
		updatePieceNode(root);
		return [left, root];
	}
	if (index === pieceEnd) {
		const right = root.right;
		root.right = undefined;
		updatePieceNode(root);
		return [root, right];
	}
	const offset = index - leftLength;
	const first = { ...root.piece, length: offset };
	const second = {
		...root.piece,
		start: root.piece.start + root.piece.step * offset,
		length: root.piece.length - offset,
	};
	return [
		mergePieceTrees(root.left, createPieceNode(overlay, first)),
		mergePieceTrees(createPieceNode(overlay, second), root.right),
	];
}

function leftmostPieceNode(node: PieceNode): PieceNode {
	while (node.left !== undefined) node = node.left;
	return node;
}

/** The last node of a tree in logical order. */
export function rightmostPieceNode(node: PieceNode): PieceNode {
	while (node.right !== undefined) node = node.right;
	return node;
}

function mergeablePieces(left: Piece, right: Piece): boolean {
	if (left.kind !== right.kind) return false;
	if (left.kind === "insert" && left.source !== (right as InsertPiece).source) return false;
	if (left.length === 1 && right.length === 1) return Math.abs(right.start - left.start) === 1;
	return left.step === right.step && left.start + left.step * left.length === right.start;
}

/** Joins two trees, fusing the last piece of the left with the first of the right when they continue each other. */
export function joinNormalized(
	overlay: ArrayOverlay,
	left: PieceNode | undefined,
	right: PieceNode | undefined,
): PieceNode | undefined {
	if (left === undefined) return right;
	if (right === undefined) return left;
	const leftPiece = rightmostPieceNode(left).piece;
	const rightPiece = leftmostPieceNode(right).piece;
	if (!mergeablePieces(leftPiece, rightPiece)) return mergePieceTrees(left, right);
	const [leftRest] = splitPieceTree(overlay, left, treeElements(left) - leftPiece.length);
	const [, rightRest] = splitPieceTree(overlay, right, rightPiece.length);
	const step = leftPiece.length === 1 ? ((rightPiece.start - leftPiece.start) as 1 | -1) : leftPiece.step;
	const combined: Piece =
		leftPiece.kind === "base"
			? { kind: "base", start: leftPiece.start, length: leftPiece.length + rightPiece.length, step }
			: {
					kind: "insert",
					source: leftPiece.source,
					start: leftPiece.start,
					length: leftPiece.length + rightPiece.length,
					step,
				};
	return joinNormalized(overlay, joinNormalized(overlay, leftRest, createPieceNode(overlay, combined)), rightRest);
}

function flattenPieceTree(node: PieceNode | undefined, output: Piece[]): void {
	if (node === undefined) return;
	flattenPieceTree(node.left, output);
	output.push(node.piece);
	flattenPieceTree(node.right, output);
}

/** The pieces of an overlay in logical order, cached until the next edit. */
export function piecesOf(overlay: ArrayOverlay): readonly Piece[] {
	if (overlay.pieces === undefined) {
		overlay.pieces = [];
		flattenPieceTree(overlay.root, overlay.pieces);
	}
	return overlay.pieces;
}

/** Builds a tree from pieces, merging neighbours that continue each other. */
export function treeFromPieces(overlay: ArrayOverlay, pieces: Piece[]): PieceNode | undefined {
	mergePieces(pieces);
	let root: PieceNode | undefined;
	for (const piece of pieces) root = mergePieceTrees(root, createPieceNode(overlay, piece));
	return root;
}

/** Replaces the whole piece tree. */
export function replaceAllPieces(overlay: ArrayOverlay, pieces: Piece[]): void {
	overlay.root = treeFromPieces(overlay, pieces);
	overlay.pieces = undefined;
	overlay.baseLocations = undefined;
	overlay.insertLocations = undefined;
}

/** The logical length of an array overlay. */
export function arrayLength(overlay: ArrayOverlay): number {
	return treeElements(overlay.root);
}

/** The piece holding a logical index; `overlay.locatedOffset` receives the offset inside it. */
export function locatePiece(overlay: ArrayOverlay, index: number): Piece {
	let node = overlay.root;
	while (node !== undefined) {
		const leftLength = treeElements(node.left);
		if (index < leftLength) node = node.left;
		else if (index >= leftLength + node.piece.length) {
			index -= leftLength + node.piece.length;
			node = node.right;
		} else {
			overlay.locatedOffset = index - leftLength;
			return node.piece;
		}
	}
	throw new RangeError("Array overlay index is out of range");
}

/** Grows the last piece of a tree by `amount` entries and updates the counts on the way. */
export function extendRightmostPiece(node: PieceNode, amount: number): void {
	if (node.right !== undefined) extendRightmostPiece(node.right, amount);
	else node.piece.length += amount;
	updatePieceNode(node);
}

/** Drops the caches derived from the pieces after an edit. */
export function invalidatePieceCaches(overlay: ArrayOverlay): void {
	overlay.pieces = undefined;
	overlay.baseLocations = undefined;
	overlay.insertLocations = undefined;
	overlay.plan = undefined;
}

function mergePieces(pieces: Piece[]): void {
	for (let index = 1; index < pieces.length; ) {
		const left = pieces[index - 1]!;
		const right = pieces[index]!;
		const sameSource =
			left.kind === right.kind && (left.kind === "base" || left.source === (right as InsertPiece).source);
		if (sameSource && left.length === 1 && right.length === 1 && Math.abs(right.start - left.start) === 1) {
			left.step = (right.start - left.start) as 1 | -1;
			left.length = 2;
			pieces.splice(index, 1);
		} else if (sameSource && left.step === right.step && left.start + left.step * left.length === right.start) {
			left.length += right.length;
			pieces.splice(index, 1);
		} else index += 1;
	}
}
