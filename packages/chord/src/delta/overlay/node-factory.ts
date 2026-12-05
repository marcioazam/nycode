// Creation of overlay nodes and the proxies a draft hands out for the containers it reads.
import { arrayOverlay, entryValueAt, hasEntryOverrideAt } from "./arrays/array-overlay.ts";
import { arrayLength, locatePiece } from "./arrays/piece-tree.ts";
import { isContainer } from "./state/node-state.ts";
import {
	type Container,
	type InsertSource,
	NODE,
	type OverlayContext,
	type OverlayNode,
	type ParentKind,
} from "./state/overlay-types.ts";

/** The overlay node of a base container, created once per context, with the proxy a draft hands out for it. */
export function createNode(
	context: OverlayContext,
	base: Container,
	parent: OverlayNode | undefined,
	parentKind: ParentKind = 0,
	parentKey: string | number = "",
	parentSource: InsertSource | undefined = undefined,
	parentPlacement = false,
): OverlayNode {
	const existing = context.rawNodes?.get(base);
	if (existing !== undefined) return existing;
	const target: object = Array.isArray(base) ? [] : {};
	const baseIndex = context.bases!.length;
	const parentIndex = parent?.baseIndex ?? -1;
	context.bases!.push(base);
	const node: OverlayNode = {
		context,
		baseIndex,
		parentIndex,
		parentKind,
		parentKey,
		parentPlacement,
		target,
		proxy: target,
	};
	if (parentSource !== undefined) node.parentSource = parentSource;
	(target as Record<PropertyKey, unknown>)[NODE] = node;
	node.proxy = new Proxy(target, context.handler);
	// The root is never reached again through a child value (tracked values are alias-free), so a change that touches
	// only the root needs no map.
	if (parent !== undefined) {
		context.rawNodes ??= new WeakMap();
		context.rawNodes.set(base, node);
	}
	context.nodes.push(node);
	return node;
}

/** The entry at a logical index: a primitive, or the proxy of a container. */
export function getArrayIndex(node: OverlayNode, index: number): unknown {
	const overlay = arrayOverlay(node);
	if (index >= arrayLength(overlay)) return undefined;
	const piece = locatePiece(overlay, index);
	const sourceIndex = piece.start + piece.step * overlay.locatedOffset;
	const value = entryValueAt(node, piece, sourceIndex);
	if (!isContainer(value)) return value;
	return createNode(
		node.context,
		value,
		node,
		piece.kind === "base" ? 1 : 2,
		sourceIndex,
		piece.kind === "insert" ? piece.source : undefined,
		piece.kind === "insert" || hasEntryOverrideAt(overlay, piece, sourceIndex),
	).proxy;
}
