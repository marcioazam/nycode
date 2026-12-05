import type { SessionInfo } from "../../../../../core/session/session-manager.ts";
import { canonicalizePath, getPathComparisonKey } from "../../../../../fs/paths.ts";

/** Comparison key for a session file path; follows symlinks and ignores case on Windows. */
export function getSessionPathKey(path: string): string {
	return getPathComparisonKey(canonicalizePath(path));
}

/** A session tree node for hierarchical display */
export interface SessionTreeNode {
	session: SessionInfo;
	children: SessionTreeNode[];
	latestActivity: number;
}

/** Flattened node for display with tree structure info */
export interface FlatSessionNode {
	session: SessionInfo;
	depth: number;
	isLast: boolean;
	/** For each ancestor level, whether there are more siblings after it */
	ancestorContinues: boolean[];
}

/**
 * Build a tree structure from sessions based on parentSessionPath.
 * Returns root nodes sorted by the latest activity in their subtree (descending).
 */
export function buildSessionTree(sessions: SessionInfo[]): SessionTreeNode[] {
	// One node per file: the same session listed twice (through a symlink, or in another case on Windows) is one row.
	const byPath = new Map<string, SessionTreeNode>();
	for (const session of sessions) {
		const key = getSessionPathKey(session.path);
		if (!byPath.has(key)) byPath.set(key, { session, children: [], latestActivity: session.modified.getTime() });
	}

	const parentOf = new Map<string, string>();
	for (const [key, node] of byPath) {
		if (!node.session.parentSessionPath) continue;
		const parentKey = getSessionPathKey(node.session.parentSessionPath);
		if (parentKey !== key && byPath.has(parentKey)) parentOf.set(key, parentKey);
	}

	// Session files that name each other as parent would leave every session of the loop without a root, hidden from
	// the list: each of them is shown as a root instead.
	const inCycle = (key: string): boolean => {
		const seen = new Set<string>();
		for (let parent = parentOf.get(key); parent !== undefined; parent = parentOf.get(parent)) {
			if (parent === key) return true;
			if (seen.has(parent)) return false;
			seen.add(parent);
		}
		return false;
	};

	const roots: SessionTreeNode[] = [];
	for (const [key, node] of byPath) {
		const parentKey = parentOf.get(key);
		const parent = parentKey === undefined || inCycle(key) ? undefined : byPath.get(parentKey);
		if (parent) {
			parent.children.push(node);
		} else {
			roots.push(node);
		}
	}

	const updateLatestActivity = (node: SessionTreeNode): number => {
		let latestActivity = node.session.modified.getTime();
		for (const child of node.children) {
			latestActivity = Math.max(latestActivity, updateLatestActivity(child));
		}
		node.latestActivity = latestActivity;
		return latestActivity;
	};

	for (const root of roots) {
		updateLatestActivity(root);
	}

	// Sort children and roots by latest activity in each subtree (descending)
	const sortNodes = (nodes: SessionTreeNode[]): void => {
		nodes.sort((a, b) => b.latestActivity - a.latestActivity);
		for (const node of nodes) {
			sortNodes(node.children);
		}
	};
	sortNodes(roots);

	return roots;
}

/**
 * Flatten tree into display list with tree structure metadata.
 */
export function flattenSessionTree(roots: SessionTreeNode[]): FlatSessionNode[] {
	const result: FlatSessionNode[] = [];

	const walk = (node: SessionTreeNode, depth: number, ancestorContinues: boolean[], isLast: boolean): void => {
		result.push({ session: node.session, depth, isLast, ancestorContinues });
		// Only show continuation line for non-root ancestors
		const continues = depth > 0 ? !isLast : false;
		node.children.forEach((child, i) => {
			walk(child, depth + 1, [...ancestorContinues, continues], i === node.children.length - 1);
		});
	};

	roots.forEach((root, i) => {
		walk(root, 0, [], i === roots.length - 1);
	});

	return result;
}
