// Dense regions: runs of an array whose base entries mostly changed, emitted as one splice instead of many sets.
import type { JsonValue } from "../../../json.ts";
import type { Path } from "../../index.ts";
import { arrayOverlay } from "../arrays/array-overlay.ts";
import { nodeBase, nodeParent, storedValue } from "../state/node-state.ts";
import type { OverlayContext, OverlayNode } from "../state/overlay-types.ts";
import { resolvePath } from "./node-paths.ts";

/** A run of array indices emitted as one splice. */
export type DenseRegion = { start: number; length: number };
/** The changed indices of one array: a list until it is long, then a bitmap. */
export type DenseCandidates = { indices: number[]; bits: Uint8Array | undefined; length: number };

let locatedDenseArray: OverlayNode | undefined;
let locatedDenseIndex = 0;

function locateDenseArrayPosition(node: OverlayNode): boolean {
	let child = node;
	for (let parent = nodeParent(child); parent !== undefined; parent = nodeParent(child)) {
		if (Array.isArray(nodeBase(parent))) {
			const overlay = arrayOverlay(parent);
			if (child.parentKind !== 1 || overlay.structural) return false;
			const sourceIndex = child.parentKey as number;
			const valueIndex = overlay.baseOverrides?.get(sourceIndex);
			const current =
				valueIndex === undefined
					? (nodeBase(parent) as JsonValue[])[sourceIndex]
					: storedValue(parent.context, valueIndex);
			if (current !== nodeBase(child)) return false;
			locatedDenseArray = parent;
			locatedDenseIndex = sourceIndex;
			return true;
		}
		child = parent;
	}
	return false;
}

/** True if a dense region of an ancestor array covers the node. */
export function hasCoveringDenseRegion(
	node: OverlayNode,
	path: Path,
	denseRegions: ReadonlyMap<OverlayNode, readonly DenseRegion[]>,
): boolean {
	for (let parent = nodeParent(node); parent !== undefined; parent = nodeParent(parent)) {
		const regions = denseRegions.get(parent);
		if (regions === undefined) continue;
		const parentPath = resolvePath(parent);
		if (parentPath === undefined || path.length <= parentPath.length) continue;
		let matches = true;
		for (let index = 0; index < parentPath.length; index++) {
			if (path[index] !== parentPath[index]) {
				matches = false;
				break;
			}
		}
		if (!matches) continue;
		const index = path[parentPath.length];
		if (typeof index === "number" && regionContaining(regions, index)) return true;
	}
	return false;
}

/** Adds a changed index, switching from a list to a bitmap after 256. */
export function addDenseCandidate(candidates: DenseCandidates, index: number): void {
	if (candidates.bits !== undefined) {
		candidates.bits[index] = 1;
		return;
	}
	candidates.indices.push(index);
	if (candidates.indices.length < 256) return;
	candidates.bits = new Uint8Array(candidates.length);
	for (const existing of candidates.indices) candidates.bits[existing] = 1;
	candidates.indices.length = 0;
}

/** Counts the node as a changed entry of the array it sits in, when it sits in an unmoved base entry. */
export function recordDenseArrayPosition(node: OverlayNode, groups: Map<OverlayNode, DenseCandidates>): void {
	if (!locateDenseArrayPosition(node)) return;
	let candidates = groups.get(locatedDenseArray!);
	if (candidates === undefined) {
		candidates = { indices: [], bits: undefined, length: (nodeBase(locatedDenseArray!) as JsonValue[]).length };
		groups.set(locatedDenseArray!, candidates);
	}
	addDenseCandidate(candidates, locatedDenseIndex);
}

/** The runs of changed entries (gaps of at most one) with at least 256 changes and half of the run changed. */
export function buildDenseRegions(candidates: DenseCandidates): DenseRegion[] {
	if (candidates.bits === undefined) return [];
	const regions: DenseRegion[] = [];
	const bits = candidates.bits;
	for (let at = 0; at < bits.length; ) {
		while (at < bits.length && bits[at] === 0) at += 1;
		if (at === bits.length) break;
		const start = at;
		let end = at;
		let count = 0;
		let gap = 0;
		while (at < bits.length) {
			if (bits[at] !== 0) {
				count += 1;
				end = at;
				gap = 0;
			} else if (++gap > 1) break;
			at += 1;
		}
		const length = end - start + 1;
		if (count >= 256 && count * 2 >= length) regions.push({ start, length });
	}
	return regions;
}

/** True if one of the regions holds the index. */
export function regionContaining(regions: readonly DenseRegion[], index: number): boolean {
	for (const region of regions) if (index >= region.start && index < region.start + region.length) return true;
	return false;
}

/** Drops the located-array scratch after an emission, so it keeps no overlay alive. */
export function resetLocatedDenseArray(): void {
	locatedDenseArray = undefined;
}

/** Drops the located-array scratch when it points into `context`: a failed emission leaves it set. */
export function forgetLocatedDenseArray(context: OverlayContext): void {
	if (locatedDenseArray?.context === context) locatedDenseArray = undefined;
}
