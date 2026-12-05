import { generateId } from "../entries/entry-ids.ts";
import type { FileEntry, LabelEntry, SessionEntry, SessionTreeNode } from "../entries/entry-types.ts";

/**
 * Build the tree of `entries` (a defensive copy of the structure). A well-formed session has exactly one root (first
 * entry with parentId === null); orphans and entries on a cyclic parent chain are returned as roots too.
 */
export function buildSessionTree(
	entries: readonly SessionEntry[],
	labelsById: ReadonlyMap<string, string>,
	labelTimestampsById: ReadonlyMap<string, string>,
): SessionTreeNode[] {
	const nodeMap = new Map<string, SessionTreeNode>();
	const roots: SessionTreeNode[] = [];

	// Create nodes with resolved labels
	for (const entry of entries) {
		const label = labelsById.get(entry.id);
		const labelTimestamp = labelTimestampsById.get(entry.id);
		nodeMap.set(entry.id, {
			entry,
			children: [],
			...(label !== undefined ? { label } : {}),
			...(labelTimestamp !== undefined ? { labelTimestamp } : {}),
		});
	}

	// Break any cyclic parentId chains before attaching children so the tree stays acyclic
	const brokenParentIds = new Set<string>();
	const visitState = new Map<string, 1 | 2>();
	for (const id of nodeMap.keys()) {
		if (visitState.has(id)) continue;
		const chain: string[] = [];
		let currId: string | null | undefined = id;
		while (currId !== null && currId !== undefined && nodeMap.has(currId)) {
			const state = visitState.get(currId);
			if (state === 2) break;
			if (state === 1) {
				const cycleBreaker = chain[chain.length - 1];
				if (cycleBreaker !== undefined) brokenParentIds.add(cycleBreaker);
				break;
			}
			visitState.set(currId, 1);
			chain.push(currId);
			const nextParentId: string | null = nodeMap.get(currId)?.entry.parentId ?? null;
			if (nextParentId === currId) {
				brokenParentIds.add(currId);
				break;
			}
			currId = nextParentId;
		}
		for (const visitedId of chain) {
			visitState.set(visitedId, 2);
		}
	}

	// Build tree
	for (const node of nodeMap.values()) {
		const entry = node.entry;
		if (entry.parentId === null || entry.parentId === entry.id || brokenParentIds.has(entry.id)) {
			roots.push(node);
		} else {
			const parent = nodeMap.get(entry.parentId);
			if (parent) {
				parent.children.push(node);
			} else {
				// Orphan - treat as root
				roots.push(node);
			}
		}
	}

	// Sort children by timestamp (oldest first, newest at bottom)
	// Use iterative approach to avoid stack overflow on deep trees
	const visited = new Set<SessionTreeNode>();
	const stack: SessionTreeNode[] = [...roots];
	for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
		if (visited.has(node)) continue;
		visited.add(node);
		node.children.sort((a, b) => new Date(a.entry.timestamp).getTime() - new Date(b.entry.timestamp).getTime());
		stack.push(...node.children);
	}

	return roots;
}

/**
 * The entries of the path `path` (root to leaf) for a standalone session: label entries dropped and re-created at
 * the end from the resolved label maps. Labels are real tree entries, so later entries can be children of labels;
 * removing them re-chains the retained path to avoid orphaned subtrees.
 */
export function rebuildPathWithLabels(
	path: readonly SessionEntry[],
	labelsById: ReadonlyMap<string, string>,
	labelTimestampsById: ReadonlyMap<string, string>,
): SessionEntry[] {
	const pathWithoutLabels: SessionEntry[] = [];
	const replacementByLabelId = new Map<string, string>();
	const pendingLabelIds: string[] = [];
	let pathParentId: string | null = null;
	for (const entry of path) {
		if (entry.type === "label") {
			pendingLabelIds.push(entry.id);
			continue;
		}
		for (const labelId of pendingLabelIds) {
			replacementByLabelId.set(labelId, entry.id);
		}
		pendingLabelIds.length = 0;
		pathWithoutLabels.push(
			entry.type === "compaction"
				? {
						...entry,
						parentId: pathParentId,
						firstKeptEntryId:
							entry.firstKeptEntryId === entry.id
								? entry.id
								: (replacementByLabelId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId),
					}
				: { ...entry, parentId: pathParentId },
		);
		pathParentId = entry.id;
	}

	// Labels of entries on the path, chained after the last path entry.
	const usedIds = new Set(pathWithoutLabels.map((e) => e.id));
	let parentId = pathWithoutLabels.at(-1)?.id ?? null;
	const labelEntries: LabelEntry[] = [];
	for (const [targetId, label] of labelsById) {
		const labelTimestamp = labelTimestampsById.get(targetId);
		if (!usedIds.has(targetId) || labelTimestamp === undefined) continue;
		const id = generateId(usedIds);
		usedIds.add(id);
		labelEntries.push({ type: "label", id, parentId, timestamp: labelTimestamp, targetId, label });
		parentId = id;
	}
	return [...pathWithoutLabels, ...labelEntries];
}

/** The path from the root to `startId`, following `parentId` through `lookup`. A cyclic parent chain ends where it closes. */
export function walkToRoot(
	startId: string | null | undefined,
	lookup: (id: string) => SessionEntry | undefined,
): SessionEntry[] {
	const path: SessionEntry[] = [];
	const visited = new Set<string>();
	let current = startId ? lookup(startId) : undefined;
	while (current && !visited.has(current.id)) {
		visited.add(current.id);
		path.push(current);
		current = current.parentId ? lookup(current.parentId) : undefined;
	}
	return path.reverse();
}

export interface EntryIndex {
	byId: Map<string, SessionEntry>;
	/** Position of each entry in the entry list. */
	fileIndexById: Map<string, number>;
	labelsById: Map<string, string>;
	labelTimestampsById: Map<string, string>;
	/** The last entry: where the next one attaches. */
	leafId: string | null;
}

/** Index `entries` (header included, skipped) by id and resolve the labels in force. */
export function indexEntries(entries: readonly FileEntry[]): EntryIndex {
	const index: EntryIndex = {
		byId: new Map(),
		fileIndexById: new Map(),
		labelsById: new Map(),
		labelTimestampsById: new Map(),
		leafId: null,
	};
	for (const [i, entry] of entries.entries()) {
		if (entry.type === "session") continue;
		index.byId.set(entry.id, entry);
		index.fileIndexById.set(entry.id, i);
		index.leafId = entry.id;
		if (entry.type === "label") {
			if (entry.label) {
				index.labelsById.set(entry.targetId, entry.label);
				index.labelTimestampsById.set(entry.targetId, entry.timestamp);
			} else {
				index.labelsById.delete(entry.targetId);
				index.labelTimestampsById.delete(entry.targetId);
			}
		}
	}
	return index;
}
