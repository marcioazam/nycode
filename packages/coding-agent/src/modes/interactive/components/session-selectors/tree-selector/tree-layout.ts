import type { SessionTreeNode } from "../../../../../core/session/session-manager.ts";
import { collectToolCall, type ToolCallInfo } from "./entry-text.ts";

/** Gutter info: position (displayIndent where connector was) and whether to show │ */
export interface GutterInfo {
	position: number; // displayIndent level where the connector was shown
	show: boolean; // true = show │, false = show spaces
}

/** Flattened tree node for navigation */
export interface FlatNode {
	node: SessionTreeNode;
	/** Indentation level (each level = 3 chars) */
	indent: number;
	/** Whether to show connector (├─ or └─) - true if parent has multiple children */
	showConnector: boolean;
	/** If showConnector, true = last sibling (└─), false = not last (├─) */
	isLast: boolean;
	/** Gutter info for each ancestor branch point */
	gutters: GutterInfo[];
	/** True if this node is a root under a virtual branching root (multiple roots) */
	isVirtualRootChild: boolean;
}

/** Where a node goes, as the depth-first walks of the full tree and of the filtered view place it. */
interface Placement {
	indent: number;
	justBranched: boolean;
	showConnector: boolean;
	isLast: boolean;
	gutters: GutterInfo[];
	isVirtualRootChild: boolean;
}

/** Placement of the roots: under a virtual branching root when there are several. */
function rootPlacement(multipleRoots: boolean, isLast: boolean): Placement {
	return {
		indent: multipleRoots ? 1 : 0,
		justBranched: multipleRoots,
		showConnector: multipleRoots,
		isLast,
		gutters: [],
		isVirtualRootChild: multipleRoots,
	};
}

/**
 * Placement of a node's children, the one rule of both walks.
 * Indentation: at indent 0 stay at 0 unless the parent has more than one child (then +1); at indent 1 children always
 * go to indent 2 (visual grouping of the subtree); at indent 2+ stay flat for single-child chains, +1 only where the
 * parent branches. A displayed connector (suppressed for virtual root children) leaves a gutter at its position, one
 * level left of the node's display indent, for every descendant.
 */
function childPlacement(parent: Placement, childCount: number, multipleRoots: boolean): (isLast: boolean) => Placement {
	const branches = childCount > 1;
	const indent = branches || (parent.justBranched && parent.indent > 0) ? parent.indent + 1 : parent.indent;
	const displayIndent = multipleRoots ? Math.max(0, parent.indent - 1) : parent.indent;
	const gutters =
		parent.showConnector && !parent.isVirtualRootChild
			? [...parent.gutters, { position: Math.max(0, displayIndent - 1), show: !parent.isLast }]
			: parent.gutters;
	return (isLast) => ({
		indent,
		justBranched: branches,
		showConnector: branches,
		isLast,
		gutters,
		isVirtualRootChild: false,
	});
}

/** Pushes items so that a stack pops them in their original order, each told whether it is the last one. */
function pushInOrder<T>(
	stack: T[],
	items: readonly SessionTreeNode[],
	make: (node: SessionTreeNode, isLast: boolean) => T,
) {
	[...items].reverse().forEach((node, fromEnd) => {
		stack.push(make(node, fromEnd === 0));
	});
}

/**
 * The whole tree in display order (the branch holding the current leaf first at every level), with its placement,
 * and the tool calls of its assistant messages by call id. Iterative: deep sessions must not overflow the stack.
 */
export function flattenSessionTree(
	roots: SessionTreeNode[],
	currentLeafId: string | null,
): { nodes: FlatNode[]; toolCalls: Map<string, ToolCallInfo> } {
	const nodes: FlatNode[] = [];
	const toolCalls = new Map<string, ToolCallInfo>();

	// Which subtrees hold the current leaf: pre-order list, then read backwards so children come before parents.
	const containsActive = new Map<SessionTreeNode, boolean>();
	const preOrder: SessionTreeNode[] = [];
	const pending: SessionTreeNode[] = [...roots].reverse();
	for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
		preOrder.push(node);
		for (const child of [...node.children].reverse()) pending.push(child);
	}
	for (const node of preOrder.reverse()) {
		const holdsLeaf = currentLeafId !== null && node.entry.id === currentLeafId;
		containsActive.set(node, holdsLeaf || node.children.some((child) => containsActive.get(child) === true));
	}
	const activeFirst = (list: readonly SessionTreeNode[]): SessionTreeNode[] => [
		...list.filter((node) => containsActive.get(node)),
		...list.filter((node) => !containsActive.get(node)),
	];

	const multipleRoots = roots.length > 1;
	const stack: Array<{ node: SessionTreeNode; place: Placement }> = [];
	pushInOrder(stack, activeFirst(roots), (node, isLast) => ({ node, place: rootPlacement(multipleRoots, isLast) }));

	for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
		const { node, place } = item;
		collectToolCall(node, toolCalls);
		nodes.push({
			node,
			indent: place.indent,
			showConnector: place.showConnector,
			isLast: place.isLast,
			gutters: place.gutters,
			isVirtualRootChild: place.isVirtualRootChild,
		});
		const placeChild = childPlacement(place, node.children.length, multipleRoots);
		pushInOrder(stack, activeFirst(node.children), (child, isLast) => ({ node: child, place: placeChild(isLast) }));
	}

	return { nodes, toolCalls };
}

/** The filtered view's tree: each visible node's nearest visible ancestor, and each node's visible children. */
export interface VisibleTree {
	multipleRoots: boolean;
	parents: Map<string, string | null>;
	children: Map<string | null, string[]>;
}

/**
 * Recompute indentation, connectors and gutters of the visible nodes, in place: filtering hides intermediate entries
 * and their descendants attach to the nearest visible ancestor. Same rule as {@link flattenSessionTree}, so single-child
 * chains do not drift right.
 */
export function layoutVisibleTree(allNodes: readonly FlatNode[], visibleNodes: readonly FlatNode[]): VisibleTree {
	const visibleIds = new Set(visibleNodes.map((n) => n.node.entry.id));
	const parentIdOf = new Map(allNodes.map((flatNode) => [flatNode.node.entry.id, flatNode.node.entry.parentId]));

	const findVisibleAncestor = (nodeId: string): string | null => {
		let currentId = parentIdOf.get(nodeId) ?? null;
		while (currentId !== null) {
			if (visibleIds.has(currentId)) return currentId;
			currentId = parentIdOf.get(currentId) ?? null;
		}
		return null;
	};

	const parents = new Map<string, string | null>();
	const children = new Map<string | null, string[]>([[null, []]]);
	for (const flatNode of visibleNodes) {
		const nodeId = flatNode.node.entry.id;
		const ancestorId = findVisibleAncestor(nodeId);
		parents.set(nodeId, ancestorId);
		const siblings = children.get(ancestorId) ?? [];
		siblings.push(nodeId);
		children.set(ancestorId, siblings);
	}

	const rootIds = children.get(null) ?? [];
	const multipleRoots = rootIds.length > 1;
	const byId = new Map(visibleNodes.map((flatNode) => [flatNode.node.entry.id, flatNode]));

	const stack: Array<{ nodeId: string; place: Placement }> = [];
	const pushIds = (ids: readonly string[], make: (isLast: boolean) => Placement): void => {
		[...ids].reverse().forEach((nodeId, fromEnd) => {
			stack.push({ nodeId, place: make(fromEnd === 0) });
		});
	};
	pushIds(rootIds, (isLast) => rootPlacement(multipleRoots, isLast));

	for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
		const flatNode = byId.get(item.nodeId);
		if (!flatNode) continue;
		const { place } = item;
		flatNode.indent = place.indent;
		flatNode.showConnector = place.showConnector;
		flatNode.isLast = place.isLast;
		flatNode.gutters = place.gutters;
		flatNode.isVirtualRootChild = place.isVirtualRootChild;
		const childIds = children.get(item.nodeId) ?? [];
		pushIds(childIds, childPlacement(place, childIds.length, multipleRoots));
	}

	return { multipleRoots, parents, children };
}
