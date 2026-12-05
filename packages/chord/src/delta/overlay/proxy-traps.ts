// The proxy handler of a draft: every read, write, delete and key listing on a draft goes through these traps.
import { setArrayIndex, setArrayLength } from "./arrays/array-edit.ts";
import { arrayMutators } from "./arrays/array-mutators.ts";
import { arrayOverlay } from "./arrays/array-overlay.ts";
import { arrayLength } from "./arrays/piece-tree.ts";
import { clonePlacement } from "./clone.ts";
import { createNode, getArrayIndex } from "./node-factory.ts";
import { arrayIndex, toArrayLength } from "./state/array-index.ts";
import {
	assertReadable,
	assertWritable,
	isContainer,
	isSettledContext,
	markDirty,
	nodeBase,
} from "./state/node-state.ts";
import {
	deleteObjectDeletion,
	deleteObjectWrite,
	hasObjectWrite,
	isObjectDeleted,
	objectHas,
	objectKeys,
	objectValue,
	setObjectDeletion,
	setObjectWrite,
} from "./state/object-entries.ts";
import { NODE, type OverlayNode } from "./state/overlay-types.ts";

const ARRAY_MUTATORS = new Set<PropertyKey>([
	"push",
	"pop",
	"shift",
	"unshift",
	"splice",
	"reverse",
	"sort",
	"fill",
	"copyWithin",
]);

/** The proxy handler every draft node uses. */
export const overlayHandler: ProxyHandler<object> = {
	deleteProperty(target, property) {
		return deleteProperty(nodeForTarget(target), property);
	},
	defineProperty(target) {
		assertWritable(nodeForTarget(target).context);
		throw new TypeError("Defining overlay properties is not supported");
	},
	get(target, property) {
		if (property === "then") {
			const node = (target as Record<PropertyKey, unknown>)[NODE] as OverlayNode | undefined;
			if (node === undefined || isSettledContext(node.context)) return undefined;
		}
		const node = nodeForTarget(target);
		if (property === NODE) return node;
		return getProperty(node, property);
	},
	getOwnPropertyDescriptor(target, property) {
		return getDescriptor(nodeForTarget(target), property);
	},
	getPrototypeOf(target) {
		const node = nodeForTarget(target);
		assertReadable(node.context);
		return Object.getPrototypeOf(nodeBase(node));
	},
	has(target, property) {
		return hasProperty(nodeForTarget(target), property);
	},
	isExtensible(target) {
		assertReadable(nodeForTarget(target).context);
		return true;
	},
	ownKeys(target) {
		return ownKeys(nodeForTarget(target));
	},
	preventExtensions(target) {
		assertWritable(nodeForTarget(target).context);
		throw new TypeError("Overlays cannot be made non-extensible");
	},
	set(target, property, value) {
		return setProperty(nodeForTarget(target), property, value);
	},
	setPrototypeOf(target) {
		assertWritable(nodeForTarget(target).context);
		throw new TypeError("Changing an overlay prototype is not supported");
	},
};

function nodeForTarget(target: object): OverlayNode {
	const node = (target as Record<PropertyKey, unknown>)[NODE] as OverlayNode | undefined;
	if (node === undefined) throw new TypeError("Cannot use a settled overlay");
	return node;
}

function getProperty(node: OverlayNode, property: PropertyKey): unknown {
	assertReadable(node.context);
	if (Array.isArray(nodeBase(node))) {
		const overlay = arrayOverlay(node);
		if (property === "length") return arrayLength(overlay);
		if (ARRAY_MUTATORS.has(property)) return arrayMutators[property as keyof typeof arrayMutators];
		const index = arrayIndex(property);
		if (index !== undefined) return getArrayIndex(node, index);
		return Reflect.get(Array.prototype, property, node.proxy);
	}
	if (typeof property === "symbol") return Reflect.get(nodeBase(node), property, node.proxy);
	const key = String(property);
	if (!objectHas(node, key)) {
		if (isObjectDeleted(node, key) || Object.hasOwn(nodeBase(node), key)) return undefined;
		return Reflect.get(nodeBase(node), property, node.proxy);
	}
	const value = objectValue(node, key);
	if (!isContainer(value)) return value;
	return createNode(node.context, value, node, 0, key, undefined, hasObjectWrite(node, key)).proxy;
}

function setProperty(node: OverlayNode, property: PropertyKey, supplied: unknown): boolean {
	assertWritable(node.context);
	if (typeof property === "symbol") throw new TypeError("Symbol writes are not supported");
	if (Array.isArray(nodeBase(node))) {
		if (property === "length") {
			setArrayLength(node, toArrayLength(supplied));
			return true;
		}
		const index = arrayIndex(property);
		if (index === undefined) throw new TypeError("Only array indices and length can be written");
		if (index > arrayLength(arrayOverlay(node))) throw new TypeError("Overlay arrays cannot contain holes");
		setArrayIndex(node, index, clonePlacement(supplied));
		return true;
	}
	const key = String(property);
	if (supplied === undefined) return deleteProperty(node, key);
	const stored = clonePlacement(supplied);
	const current = objectValue(node, key);
	const wasDeleted = isObjectDeleted(node, key);
	if (!wasDeleted && !isContainer(stored) && current === stored) return true;
	node.appends?.delete(key);
	setObjectWrite(node, key, stored);
	if (wasDeleted && Object.hasOwn(nodeBase(node), key)) {
		if (node.readded === undefined) node.readded = new Set();
		node.readded.add(key);
	}
	deleteObjectDeletion(node, key);
	markDirty(node);
	return true;
}

function deleteProperty(node: OverlayNode, property: PropertyKey): boolean {
	assertWritable(node.context);
	if (typeof property === "symbol") throw new TypeError("Symbol writes are not supported");
	if (Array.isArray(nodeBase(node))) throw new TypeError("Overlay arrays cannot contain holes");
	const key = String(property);
	if (!objectHas(node, key)) return true;
	node.appends?.delete(key);
	deleteObjectWrite(node, key);
	node.readded?.delete(key);
	setObjectDeletion(node, key);
	markDirty(node);
	return true;
}

function hasProperty(node: OverlayNode, property: PropertyKey): boolean {
	assertReadable(node.context);
	if (Array.isArray(nodeBase(node))) {
		if (property === "length") return true;
		const index = arrayIndex(property);
		if (index !== undefined) return index < arrayLength(arrayOverlay(node));
		return property in Array.prototype;
	}
	return typeof property === "symbol" ? property in nodeBase(node) : objectHas(node, String(property));
}

function ownKeys(node: OverlayNode): ArrayLike<string | symbol> {
	assertReadable(node.context);
	if (!Array.isArray(nodeBase(node))) return objectKeys(node);
	const length = arrayLength(arrayOverlay(node));
	const keys = new Array<string>(length + 1);
	for (let index = 0; index < length; index++) keys[index] = String(index);
	keys[length] = "length";
	return keys;
}

function getDescriptor(node: OverlayNode, property: PropertyKey): PropertyDescriptor | undefined {
	assertReadable(node.context);
	if (Array.isArray(nodeBase(node))) {
		if (property === "length") {
			const length = arrayLength(arrayOverlay(node));
			(node.target as unknown[]).length = length;
			return Reflect.getOwnPropertyDescriptor(node.target, "length");
		}
		const index = arrayIndex(property);
		if (index === undefined || index >= arrayLength(arrayOverlay(node))) return undefined;
	} else {
		if (typeof property === "symbol" || !objectHas(node, String(property))) return undefined;
	}
	return {
		configurable: true,
		enumerable: true,
		writable: node.context.status.value === "open",
		value: getProperty(node, property),
	};
}
