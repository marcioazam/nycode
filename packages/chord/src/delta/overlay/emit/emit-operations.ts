// Turns the dirty nodes of a context into the operations of one change, folding or replacing where a path is unsafe or too large.
import type { JsonValue } from "../../../json.ts";
import type { NonEmptyPath, Op, Path } from "../../index.ts";
import { MAX_DELTA_OPERATIONS } from "../../ops/delta-limits.ts";
import { RESERVED_SEGMENTS } from "../../ops/path-safety.ts";
import { arrayOverlay } from "../arrays/array-overlay.ts";
import { cloneNode } from "../clone.ts";
import { nodeBase, nodeParent } from "../state/node-state.ts";
import type { OverlayContext, OverlayNode } from "../state/overlay-types.ts";
import {
	addDenseCandidate,
	buildDenseRegions,
	type DenseCandidates,
	type DenseRegion,
	hasCoveringDenseRegion,
	recordDenseArrayPosition,
	resetLocatedDenseArray,
} from "./dense-regions.ts";
import { emitArrayOperations } from "./emit-array.ts";
import { emitObjectOperations } from "./emit-object.ts";
import { resolvePath } from "./node-paths.ts";

const MAX_SIMPLE_OBJECT_NODES = 128;

/** The operations of one change, or a single replacement of the root when they exceed the limit. */
export function emitOperations(context: OverlayContext): Op[] {
	const simple = emitSimpleObjectOperations(context);
	if (simple !== undefined) return simple;
	const operations: Op[] = [];
	const forcedFolds = new Map<OverlayNode, Path>();
	const emissionPaths = new Map<OverlayNode, Path>();
	const denseIndices = new Map<OverlayNode, DenseCandidates>();
	for (const node of context.dirty) {
		recordDenseArrayPosition(node, denseIndices);
		if (Array.isArray(nodeBase(node))) {
			const overlay = arrayOverlay(node);
			if (!overlay.structural && (overlay.baseOverrides?.size ?? 0) > 0) {
				let candidates = denseIndices.get(node);
				if (candidates === undefined) {
					candidates = { indices: [], bits: undefined, length: (nodeBase(node) as JsonValue[]).length };
					denseIndices.set(node, candidates);
				}
				for (const index of overlay.baseOverrides!.keys()) addDenseCandidate(candidates, index);
			}
		}
	}
	const denseRegions = new Map<OverlayNode, DenseRegion[]>();
	for (const [array, candidates] of denseIndices) {
		const path = resolvePath(array);
		if (path === undefined || path.some((segment) => typeof segment === "string" && RESERVED_SEGMENTS.has(segment))) {
			continue;
		}
		const regions = buildDenseRegions(candidates);
		if (regions.length > 0) denseRegions.set(array, regions);
	}
	for (const node of context.dirty) {
		const path = resolvePath(node);
		if (path === undefined) continue;
		if (hasCoveringDenseRegion(node, path, denseRegions)) continue;
		emissionPaths.set(node, path);
		if (!Array.isArray(nodeBase(node)) && hasReservedMutation(node)) forcedFolds.set(node, path);
		const reservedAt = path.findIndex((segment) => typeof segment === "string" && RESERVED_SEGMENTS.has(segment));
		if (reservedAt >= 0) {
			let ancestor = node;
			for (let depth = path.length; depth > reservedAt; depth--) ancestor = nodeParent(ancestor)!;
			forcedFolds.set(ancestor, path.slice(0, reservedAt));
		}
	}
	for (const [node, path] of forcedFolds) emissionPaths.set(node, path);
	for (const node of denseRegions.keys()) {
		const path = resolvePath(node);
		if (path !== undefined && !hasCoveringDenseRegion(node, path, denseRegions)) emissionPaths.set(node, path);
	}
	let maxDepth = 0;
	for (const path of emissionPaths.values()) maxDepth = Math.max(maxDepth, path.length);
	const buckets: OverlayNode[][] = Array.from({ length: maxDepth + 1 }, () => []);
	for (const [node, path] of emissionPaths) buckets[path.length]!.push(node);
	const folded = new Set<OverlayNode>();
	for (const bucket of buckets) {
		for (const node of bucket) {
			const path = emissionPaths.get(node)!;
			if (hasPlacementAncestor(node) || hasFoldedAncestor(node, folded)) continue;
			if (forcedFolds.has(node)) {
				emitSet(operations, path, cloneNode(node));
				folded.add(node);
				continue;
			}
			if (Array.isArray(nodeBase(node))) emitArrayOperations(node, path, operations, denseRegions.get(node));
			else emitObjectOperations(node, path, operations);
			if (operations.length > MAX_DELTA_OPERATIONS) {
				resetLocatedDenseArray();
				return [["r", cloneNode(context.root!)]];
			}
		}
	}
	resetLocatedDenseArray();
	return operations;
}

function emitSimpleObjectOperations(context: OverlayContext): Op[] | undefined {
	const nodes: OverlayNode[] = [];
	for (const node of context.dirty) {
		if (Array.isArray(nodeBase(node)) || hasReservedMutation(node) || hasPlacementAncestor(node)) return undefined;
		for (let parent = nodeParent(node); parent !== undefined; parent = nodeParent(parent)) {
			if (Array.isArray(nodeBase(parent))) return undefined;
		}
		const path = resolvePath(node);
		if (path === undefined) continue;
		for (const segment of path) {
			if (typeof segment === "string" && RESERVED_SEGMENTS.has(segment)) return undefined;
		}
		nodes.push(node);
		if (nodes.length > MAX_SIMPLE_OBJECT_NODES) return undefined;
	}
	// Stable insertion sort avoids comparator/bucket allocations for the usual
	// handful of dirty object nodes.
	for (let index = 1; index < nodes.length; index++) {
		const node = nodes[index]!;
		const depth = node.preparedPath!.length;
		let at = index;
		while (at > 0 && nodes[at - 1]!.preparedPath!.length > depth) {
			nodes[at] = nodes[at - 1]!;
			at -= 1;
		}
		nodes[at] = node;
	}
	const operations: Op[] = [];
	let canMaterializeDirectly = true;
	for (const node of nodes) {
		if (emitObjectOperations(node, node.preparedPath!, operations)) canMaterializeDirectly = false;
		if (operations.length > MAX_DELTA_OPERATIONS) return [["r", cloneNode(context.root!)]];
	}
	context.simpleObjectMaterialization = canMaterializeDirectly;
	return operations;
}

function hasReservedMutation(node: OverlayNode): boolean {
	if (node.writeKey !== undefined && RESERVED_SEGMENTS.has(node.writeKey)) return true;
	if (node.deleteKey !== undefined && RESERVED_SEGMENTS.has(node.deleteKey)) return true;
	if (node.writes !== undefined) {
		for (const key of node.writes.keys()) if (RESERVED_SEGMENTS.has(key)) return true;
	}
	if (node.deletes !== undefined) {
		for (const key of node.deletes) if (RESERVED_SEGMENTS.has(key)) return true;
	}
	return false;
}

function hasFoldedAncestor(node: OverlayNode, folded: ReadonlySet<OverlayNode>): boolean {
	for (let parent = nodeParent(node); parent !== undefined; parent = nodeParent(parent))
		if (folded.has(parent)) return true;
	return false;
}

function hasPlacementAncestor(node: OverlayNode): boolean {
	for (let current: OverlayNode | undefined = node; current !== undefined; current = nodeParent(current)) {
		if (nodeParent(current) !== undefined && current.parentPlacement) return true;
	}
	return false;
}

function emitSet(operations: Op[], path: Path, value: JsonValue): void {
	if (path.length === 0) operations.push(["r", value]);
	else operations.push(["s", path as NonEmptyPath, value]);
}
