// The life of an overlay context: creation, and the three ways it ends (aborted, released after a large change, cleared).
import type { CompetitorRegistry } from "./competitors.ts";
import { forgetLocatedDenseArray } from "./emit/dense-regions.ts";
import { createNode } from "./node-factory.ts";
import { overlayHandler } from "./proxy-traps.ts";
import { type Container, NODE, type OverlayContext, RELEASED } from "./state/overlay-types.ts";

/** A new context over `root`, for a draft (`replacement` false) or a whole-value replacement. */
export function createContext<T extends object>(
	competitors: WeakRef<CompetitorRegistry>,
	owner: object,
	baseRevision: number,
	root: T,
	replacement: boolean,
	base: T,
): OverlayContext {
	const context: OverlayContext = {
		owner,
		competitors,
		baseRevision,
		status: { value: "open" },
		root: undefined,
		bases: [],
		stored: undefined,
		dirty: [],
		nodes: [],
		rawNodes: undefined,
		ops: undefined,
		replacement,
		replacementNoop: false,
		baseValue: base,
		overlayReleased: false,
		simpleObjectMaterialization: false,
		registryRef: undefined,
		handler: overlayHandler,
	};
	context.root = createNode(context, root as Container, undefined);
	return context;
}

/** Aborts a context that is still live and releases it. */
export function abortContext(context: OverlayContext): void {
	if (context.status.value === "aborted" || context.status.value === "consumed" || context.status.value === "stale")
		return;
	context.status.value = "aborted";
	clearContext(context);
}

/** Releases the overlay of a large context in O(1): drops the context's references, not each node's. */
export function releaseOverlayReferences(context: OverlayContext): void {
	context.competitors.deref()?.release(context);
	forgetLocatedDenseArray(context);
	context.overlayReleased = true;
	context.dirty.length = 0;
	context.nodes.length = 0;
	context.rawNodes = undefined;
	context.ops = undefined;
	context.root = undefined;
	context.bases = undefined;
	context.stored = undefined;
	context.baseValue = undefined;
}

/** Releases a context and resets every node, so proxies kept by callers hold nothing. */
export function clearContext(context: OverlayContext): void {
	context.competitors.deref()?.release(context);
	forgetLocatedDenseArray(context);
	for (const node of context.nodes) {
		if (Array.isArray(node.target)) node.target.length = 0;
		Reflect.deleteProperty(node.target, NODE);
		node.writes?.clear();
		node.deletes?.clear();
		node.readded?.clear();
		if (node.array?.pieces !== undefined) node.array.pieces.length = 0;
		if (node.array !== undefined) {
			node.array.root = undefined;
			node.array.baseLocations = undefined;
			node.array.insertLocations = undefined;
		}
		node.array?.baseOverrides?.clear();
		node.array?.insertOverrides?.clear();
		node.parentSource = undefined;
		node.target = RELEASED;
		node.proxy = RELEASED;
		node.writeKey = undefined;
		node.writeValue = undefined;
		node.writes = undefined;
		node.deleteKey = undefined;
		node.deletes = undefined;
		node.readded = undefined;
		node.array = undefined;
		node.subtreeDirty = undefined;
		node.preparedPath = undefined;
	}
	context.dirty.length = 0;
	context.nodes.length = 0;
	context.rawNodes = undefined;
	context.ops = undefined;
	context.root = undefined;
	context.bases = undefined;
	context.stored = undefined;
	context.baseValue = undefined;
	context.overlayReleased = true;
}
