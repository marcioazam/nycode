// Copies of overlay values: `cloneNode` keeps untouched subtrees shared, `clonePlacement` copies a value to be placed in the draft.
import { copyJson, type JsonValue } from "../../json.ts";
import { defineData } from "../apply-immutable-trusted.ts";
import { arrayOverlay, entryValueAt } from "./arrays/array-overlay.ts";
import { piecesOf } from "./arrays/piece-tree.ts";
import { assertReadable, isContainer, nodeBase } from "./state/node-state.ts";
import { objectKeys, objectValue } from "./state/object-entries.ts";
import { type Container, NODE, type OverlayContext, type OverlayNode, type Stored } from "./state/overlay-types.ts";

/** A detached copy of a value being placed in the draft; draft proxies are copied through their overlay. */
export function clonePlacement(value: unknown): Stored {
	const proxyNode = isContainer(value) ? (Reflect.get(value, NODE) as OverlayNode | undefined) : undefined;
	return proxyNode === undefined ? copyJson(value) : clonePlacementNode(proxyNode);
}

/** The value of a node as plain JSON, sharing every subtree the change left untouched. */
export function cloneNode(node: OverlayNode): Container {
	assertReadable(node.context);
	if (Array.isArray(nodeBase(node))) {
		const overlay = arrayOverlay(node);
		const result: JsonValue[] = [];
		for (const piece of piecesOf(overlay)) {
			for (let offset = 0; offset < piece.length; offset++) {
				const sourceIndex = piece.start + piece.step * offset;
				result.push(cloneStored(entryValueAt(node, piece, sourceIndex), node.context));
			}
		}
		return result;
	}
	const result = Object.create(Object.getPrototypeOf(nodeBase(node))) as Record<string, JsonValue>;
	for (const key of objectKeys(node)) defineData(result, key, cloneStored(objectValue(node, key), node.context));
	return result;
}

/** A stored value as plain JSON, copying only the subtrees the change touched. */
export function cloneStored(value: Stored, context: OverlayContext): Stored {
	if (!isContainer(value)) return value;
	const node = context.rawNodes?.get(value);
	return node === undefined || (!node.dirty && !node.subtreeDirty) ? value : cloneNode(node);
}

function clonePlacementNode(node: OverlayNode): Container {
	assertReadable(node.context);
	if (Array.isArray(nodeBase(node))) {
		const overlay = arrayOverlay(node);
		const result: JsonValue[] = [];
		for (const piece of piecesOf(overlay)) {
			for (let offset = 0; offset < piece.length; offset++) {
				const sourceIndex = piece.start + piece.step * offset;
				result.push(clonePlacementStored(entryValueAt(node, piece, sourceIndex), node.context));
			}
		}
		return result;
	}
	const result = Object.create(Object.getPrototypeOf(nodeBase(node))) as Record<string, JsonValue>;
	for (const key of objectKeys(node))
		defineData(result, key, clonePlacementStored(objectValue(node, key), node.context));
	return result;
}

/** A stored value copied in full, as a placement needs. */
export function clonePlacementStored(value: Stored, context: OverlayContext): Stored {
	if (!isContainer(value)) return copyJson(value);
	const node = context.rawNodes?.get(value);
	return node === undefined ? copyJson(value) : clonePlacementNode(node);
}
