// The writes and deletions of an object node over its base, and the key order the draft shows.
import type { JsonValue } from "../../../json.ts";
import { arrayIndex } from "./array-index.ts";
import { nodeBase, releaseStoredValue, replaceStoredValue, storedValue, storeValue } from "./node-state.ts";
import type { OverlayNode, Stored } from "./overlay-types.ts";

/** True if the key was written in this change. */
export function hasObjectWrite(node: OverlayNode, key: string): boolean {
	return node.writeKey === key || (node.writes?.has(key) ?? false);
}

/** Records a write of `key`, keeping one slot inline until a second key is written. */
export function setObjectWrite(node: OverlayNode, key: string, value: Stored): void {
	if (node.writes !== undefined) {
		const reference = node.writes.get(key);
		node.writes.set(
			key,
			reference === undefined ? storeValue(node.context, value) : replaceStoredValue(node.context, reference, value),
		);
		return;
	}
	if (node.writeKey === undefined || node.writeKey === key) {
		node.writeKey = key;
		node.writeValue =
			node.writeValue === undefined
				? storeValue(node.context, value)
				: replaceStoredValue(node.context, node.writeValue, value);
		return;
	}
	node.writes = new Map();
	node.writes.set(node.writeKey, node.writeValue!);
	node.writes.set(key, storeValue(node.context, value));
	node.writeKey = undefined;
	node.writeValue = undefined;
}

/** Forgets the write of `key`. */
export function deleteObjectWrite(node: OverlayNode, key: string): void {
	if (node.writeKey === key) {
		node.writeKey = undefined;
		releaseStoredValue(node.context, node.writeValue!);
		node.writeValue = undefined;
	} else {
		const reference = node.writes?.get(key);
		if (reference !== undefined) releaseStoredValue(node.context, reference);
		node.writes?.delete(key);
	}
}

/** True if the key was deleted in this change. */
export function isObjectDeleted(node: OverlayNode, key: string): boolean {
	return node.deleteKey === key || (node.deletes?.has(key) ?? false);
}

/** Records the deletion of `key`, keeping one slot inline until a second key is deleted. */
export function setObjectDeletion(node: OverlayNode, key: string): void {
	if (node.deletes !== undefined) {
		node.deletes.add(key);
		return;
	}
	if (node.deleteKey === undefined || node.deleteKey === key) {
		node.deleteKey = key;
		return;
	}
	node.deletes = new Set();
	node.deletes.add(node.deleteKey);
	node.deletes.add(key);
	node.deleteKey = undefined;
}

/** Forgets the deletion of `key`. */
export function deleteObjectDeletion(node: OverlayNode, key: string): void {
	if (node.deleteKey === key) node.deleteKey = undefined;
	else node.deletes?.delete(key);
}

/** True if the draft has `key`: written, or in the base and not deleted. */
export function objectHas(node: OverlayNode, key: string): boolean {
	if (isObjectDeleted(node, key)) return false;
	return hasObjectWrite(node, key) || Object.hasOwn(nodeBase(node), key);
}

/** The value of `key` in the draft: the write, else the base value. */
export function objectValue(node: OverlayNode, key: string): Stored {
	if (node.writeKey === key) return storedValue(node.context, node.writeValue!);
	const reference = node.writes?.get(key);
	if (reference !== undefined) return storedValue(node.context, reference);
	return (nodeBase(node) as Record<string, JsonValue>)[key]!;
}

/** The own keys the draft shows, in the order a plain object would: indices ascending, then insertion order. */
export function objectKeys(node: OverlayNode): string[] {
	let existingKeysOnly =
		node.deleteKey === undefined &&
		node.deletes === undefined &&
		node.readded === undefined &&
		(node.writeKey === undefined || Object.hasOwn(nodeBase(node), node.writeKey));
	if (existingKeysOnly && node.writes !== undefined) {
		for (const key of node.writes.keys()) {
			if (!Object.hasOwn(nodeBase(node), key)) {
				existingKeysOnly = false;
				break;
			}
		}
	}
	if (existingKeysOnly) return Object.keys(nodeBase(node));
	const keys = Object.keys(nodeBase(node)).filter((key) => !isObjectDeleted(node, key) && !node.readded?.has(key));
	const seen = new Set(keys);
	if (node.writeKey !== undefined && !seen.has(node.writeKey)) {
		keys.push(node.writeKey);
		seen.add(node.writeKey);
	}
	if (node.writes !== undefined) {
		for (const key of node.writes.keys()) {
			if (seen.has(key)) continue;
			keys.push(key);
			seen.add(key);
		}
	}
	const indices: number[] = [];
	const strings: string[] = [];
	for (const key of keys) {
		const index = arrayIndex(key);
		if (index === undefined) strings.push(key);
		else indices.push(index);
	}
	indices.sort((left, right) => left - right);
	return [...indices.map(String), ...strings];
}
