// Operations for an object node (writes, deletes, appends) and for one changed value.
import type { JsonValue } from "../../../json.ts";
import type { NonEmptyPath, Op, Path } from "../../index.ts";
import { DEFAULT_OVERLAP_SCAN, MAX_DELTA_OPERATIONS } from "../../ops/delta-limits.ts";
import { equalJson } from "../../ops/json-equal.ts";
import { overlap, ownedSlice } from "../../ops/text.ts";
import { cloneStored } from "../clone.ts";
import { isContainer, nodeBase, storedValue } from "../state/node-state.ts";
import { objectValue } from "../state/object-entries.ts";
import type { OverlayNode, Stored } from "../state/overlay-types.ts";

function emitObjectWrite(node: OverlayNode, path: Path, operations: Op[], key: string, value: Stored): boolean {
	const nextPath = [...path, key] as unknown as NonEmptyPath;
	const appended = node.appends?.get(key);
	if (appended !== undefined) {
		operations.push(["a", nextPath, appended]);
		return false;
	}
	const before =
		node.readded?.has(key) || !Object.hasOwn(nodeBase(node), key)
			? undefined
			: (nodeBase(node) as Record<string, JsonValue>)[key];
	const after = cloneStored(value, node.context);
	const emitted = emitChangedValue(operations, nextPath, before, after);
	return isContainer(before) && isContainer(after) && !emitted;
}

/** Appends the operations of an object node; true when a container write needed normalization. */
export function emitObjectOperations(node: OverlayNode, path: Path, operations: Op[]): boolean {
	// Immutable replay must encode delete-and-readd explicitly so string-key
	// insertion order matches the draft.
	if (node.readded !== undefined) {
		for (const key of node.readded) {
			if (Object.hasOwn(nodeBase(node), key)) operations.push(["d", [...path, key] as unknown as NonEmptyPath]);
		}
	}
	let normalizedContainerWrite = false;
	if (node.writeKey !== undefined)
		normalizedContainerWrite = emitObjectWrite(
			node,
			path,
			operations,
			node.writeKey,
			objectValue(node, node.writeKey),
		);
	if (node.writes !== undefined) {
		for (const [key, valueIndex] of node.writes) {
			if (operations.length > MAX_DELTA_OPERATIONS) return normalizedContainerWrite;
			if (emitObjectWrite(node, path, operations, key, storedValue(node.context, valueIndex)))
				normalizedContainerWrite = true;
		}
	}
	if (node.deleteKey !== undefined && Object.hasOwn(nodeBase(node), node.deleteKey)) {
		operations.push(["d", [...path, node.deleteKey] as unknown as NonEmptyPath]);
	}
	if (node.deletes !== undefined) {
		for (const key of node.deletes) {
			if (operations.length > MAX_DELTA_OPERATIONS) return normalizedContainerWrite;
			if (Object.hasOwn(nodeBase(node), key)) operations.push(["d", [...path, key] as unknown as NonEmptyPath]);
		}
	}
	return normalizedContainerWrite;
}

/** Appends the cheapest operations from `before` to `after` (append, truncate and append, or set); true if it emitted any. */
export function emitChangedValue(
	operations: Op[],
	path: NonEmptyPath,
	before: JsonValue | undefined,
	after: JsonValue,
): boolean {
	if (!isContainer(after) && before === after) return false;
	if (isContainer(before) && isContainer(after) && equalJson(before, after)) return false;
	if (typeof before === "string" && typeof after === "string") {
		// O(length): any slice of a rope makes V8 flatten all of it, so this prefix check copies the whole string once per
		// change, even when the writer only appended. Streaming writers use appendText(), which skips it. The op text gets
		// a copy of its own, so it does not keep the whole of `after` alive.
		if (after.length > before.length && after.slice(0, before.length) === before) {
			operations.push(["a", path, ownedSlice(after, before.length)]);
			return true;
		}
		const shared = overlap(before, after, DEFAULT_OVERLAP_SCAN);
		if (shared > 0) {
			operations.push(["t", path, before.length - shared]);
			if (after.length > shared) operations.push(["a", path, ownedSlice(after, shared)]);
			return true;
		}
	}
	operations.push(["s", path, after]);
	return true;
}
