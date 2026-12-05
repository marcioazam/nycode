// Reading and guarding the state every overlay node shares: base value, parent, stored values, settled checks, dirty marks.
import {
	type Container,
	type OverlayContext,
	type OverlayNode,
	RELEASED,
	type Stored,
	type StoredRef,
} from "./overlay-types.ts";

/** The base container a node overlays. */
export function nodeBase(node: OverlayNode): Container {
	return node.context.bases![node.baseIndex]!;
}

/** The overlay node of the parent container, or `undefined` at the root. */
export function nodeParent(node: OverlayNode): OverlayNode | undefined {
	return node.parentIndex < 0 ? undefined : node.context.nodes[node.parentIndex];
}

/** Keeps a value in the context: primitives inline, containers by index. */
export function storeValue(context: OverlayContext, value: Stored): StoredRef {
	if (!isContainer(value)) return value;
	// Created on the first container write: primitive writes never store.
	context.stored ??= [];
	const index = context.stored.length;
	context.stored.push(value);
	return { index };
}

/** The value a stored reference stands for. */
export function storedValue(context: OverlayContext, reference: StoredRef): Stored {
	return typeof reference === "object" && reference !== null ? context.stored![reference.index]! : reference;
}

/** Stores `value` in place of the one `reference` stands for, reusing the slot of a container. */
export function replaceStoredValue(context: OverlayContext, reference: StoredRef, value: Stored): StoredRef {
	if (isContainer(value)) {
		if (typeof reference === "object" && reference !== null) {
			context.stored![reference.index] = value;
			return reference;
		}
		return storeValue(context, value);
	}
	if (typeof reference === "object" && reference !== null) context.stored![reference.index] = RELEASED;
	return value;
}

/** Drops the container a stored reference points at. */
export function releaseStoredValue(context: OverlayContext, reference: StoredRef): void {
	if (typeof reference === "object" && reference !== null) context.stored![reference.index] = RELEASED;
}

/** True once a context was consumed, aborted, made stale or released. */
export function isSettledContext(context: OverlayContext): boolean {
	return (
		context.overlayReleased ||
		context.status.value === "consumed" ||
		context.status.value === "aborted" ||
		context.status.value === "stale"
	);
}

/** Throws unless the context can still be read. */
export function assertReadable(context: OverlayContext): void {
	if (isSettledContext(context)) throw new TypeError("Cannot use a settled overlay");
}

/** Throws unless the context is open for writes. */
export function assertWritable(context: OverlayContext): void {
	assertReadable(context);
	if (context.status.value !== "open") throw new TypeError("Prepared overlays are read-only");
}

/** Marks a node, and every ancestor's subtree, as changed in this context. */
export function markDirty(node: OverlayNode): void {
	if (node.dirty) return;
	node.dirty = true;
	node.context.dirty.push(node);
	for (let parent = nodeParent(node); parent !== undefined; parent = nodeParent(parent)) parent.subtreeDirty = true;
}

/** True for a JSON array or object. */
export function isContainer(value: unknown): value is Container {
	return value !== null && typeof value === "object";
}
