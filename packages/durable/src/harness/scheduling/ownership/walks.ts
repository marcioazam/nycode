/** Walks up and down the ownership tree, and the live ordinary owned work they find. */
import { INTENT_KEY, ownedKey } from "../../../session/keys.ts";
import type { TaskId } from "../../../types.ts";
import { readLiveRecord, recordRead } from "../coordination/decision-region.ts";
import { addTo, conversationOf, parentNode, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import type { AnyTaskRecord, Finalized, Node, Overlay, Step, TaskNode, Up } from "../model/types.ts";
import { edgeOf, knownNode } from "./tree-index.ts";

/** Walk up from `start`: owner tasks and conversations, ending at an ownerless root or an edge not loaded yet. */
export function* walkUp(s: SchedulerState, start: Up, overlay?: Overlay): Generator<Step> {
	let at: Up | undefined = start;
	while (at !== undefined) {
		if (at.kind === "task") {
			const node = knownNode(s, at.task, overlay);
			if (node === undefined) {
				yield { kind: "unknown" };
				return;
			}
			yield { kind: "task", task: at.task, node };
			at = parentOf(node);
		} else {
			yield { kind: "conversation", conversation: at.conversation };
			const edge = edgeOf(s, at.conversation, overlay);
			if (edge === undefined) {
				yield { kind: "unknown" };
				return;
			}
			at = edge === null ? undefined : { kind: "task", task: edge };
		}
	}
}

/**
 * The tasks below `start` that a walk down reaches: those `below` lists and, under an overlay, the commit's new tasks,
 * with its candidates in place of committed records. Background tasks are reached but not entered, unless
 * `crossBackground`, and neither are the tasks `enter` rejects. A loop, as chains can be deeper than the call stack.
 */
export function* walkDown(
	s: SchedulerState,
	start: Node,
	options: {
		readonly overlay?: Overlay;
		readonly crossBackground?: boolean;
		readonly enter?: (id: TaskId) => boolean;
	} = {},
): Generator<{ readonly id: TaskId; readonly node: TaskNode; readonly live: AnyTaskRecord | undefined }> {
	const { overlay, crossBackground = false, enter } = options;
	const links = overlay === undefined ? undefined : overlayLinks(s, overlay);
	const pending: Node[] = [start];
	for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
		recordRead(s, ownedKey(at));
		for (const children of [s.tree.below.get(at), links?.get(at)]) {
			for (const child of children ?? []) {
				if (typeof child === "string") {
					pending.push(child);
					continue;
				}
				const record = overlay?.tasks.get(child) ?? s.live.get(child);
				const node = record ?? s.tree.settled.get(child);
				if (node === undefined) continue;
				const live = record !== undefined && record.state.status !== "terminal" ? record : undefined;
				yield { id: child, node, live };
				if ((crossBackground || !node.background) && (enter === undefined || enter(child))) pending.push(child);
			}
		}
	}
}

/**
 * The links walks down need for the commit's new tasks: each one under its parent node, then each node above it that
 * `below` does not list yet, until one it lists, a live task (always listed), or the chain's end.
 */
function overlayLinks(s: SchedulerState, overlay: Overlay): ReadonlyMap<Node, ReadonlySet<Node>> {
	if (overlay.links !== undefined) return overlay.links;
	const links = new Map<Node, Set<Node>>();
	for (const record of overlay.tasks.values()) {
		if (s.live.has(record.id) || s.tree.settled.has(record.id)) continue;
		let child: Node = record.id;
		let parent: Node | null | undefined = parentNode(record);
		while (parent !== undefined && parent !== null && links.get(parent)?.has(child) !== true) {
			addTo(links, parent, child);
			if (typeof parent !== "string" && (s.live.has(parent) || overlay.tasks.has(parent))) break;
			let above: Node | null | undefined;
			if (typeof parent === "string") {
				above = edgeOf(s, conversationOf(parent), overlay);
			} else {
				const fields = s.tree.settled.get(parent);
				above = fields === undefined ? undefined : parentNode(fields);
			}
			if (above !== undefined && above !== null && s.tree.below.get(above)?.has(parent) === true) break;
			child = parent;
			parent = above;
		}
	}
	overlay.links = links;
	return links;
}

/**
 * The live ordinary owned work of `owner` (spec §5.5): the live non-background tasks below it that a walk down reaches
 * without entering a background task; with `first`, only the first. Candidates in `overlay` replace committed records;
 * the walk does not enter tasks in `done`, which have none. Owner chains must be loaded.
 */
export function ownedLive(
	s: SchedulerState,
	owner: TaskId,
	options: { readonly overlay?: Overlay; readonly first?: boolean; readonly done?: Finalized } = {},
): TaskId[] {
	const { overlay, first = false, done } = options;
	const found: TaskId[] = [];
	const walk = walkDown(s, owner, {
		...(overlay === undefined ? {} : { overlay }),
		...(done === undefined ? {} : { enter: (id: TaskId) => !done.has(id) }),
	});
	for (const { id, node, live } of walk) {
		if (live === undefined || node.background) continue;
		found.push(id);
		if (first) break;
	}
	return found;
}

export function hasOwnedLive(s: SchedulerState, owner: TaskId, overlay?: Overlay, done?: Finalized): boolean {
	const options = {
		first: true,
		...(overlay === undefined ? {} : { overlay }),
		...(done === undefined ? {} : { done }),
	};
	return ownedLive(s, owner, options).length > 0;
}

/**
 * The nearest live task above ended ordinary work `node`, in the overlay's view: the one that work held, if any. Work
 * at or below a background task holds nothing above it.
 */
export function nearestLiveAbove(s: SchedulerState, node: TaskNode, overlay?: Overlay): AnyTaskRecord | undefined {
	recordRead(s, INTENT_KEY);
	for (let current = node; !current.background; ) {
		const owner = current.owner ?? edgeOf(s, current.conversationId, overlay);
		if (owner === undefined || owner === null) return undefined;
		const record = overlay?.tasks.get(owner) ?? readLiveRecord(s, owner);
		if (record !== undefined && record.state.status !== "terminal") return record;
		const above = record ?? s.tree.settled.get(owner);
		if (above === undefined) return undefined;
		current = above;
	}
	return undefined;
}
