/** The ownership index: owner edges, ended tasks' fields, the downward tree around live work, and its sweep. */
import { conversationKey } from "../../../session/keys.ts";
import type { ConversationId, TaskId } from "../../../types.ts";
import { recordRead } from "../coordination/decision-region.ts";
import { addTo, conversationNode, conversationOf, deleteFrom, parentNode } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import type { Node, Overlay, TaskNode } from "../model/types.ts";

export function setEdge(s: SchedulerState, conversationId: ConversationId, owner: TaskId | null): void {
	s.tree.edges.set(conversationId, owner);
	// The conversation now hangs from its owner, or is a root; with nothing below it, it waits for the sweep.
	relistNode(s, conversationNode(conversationId));
	dropIfUnneeded(s, conversationNode(conversationId));
}

/** Know a terminal task a chain load read, so walks pass through it; its own chain is not loaded yet. */
export function settleNode(s: SchedulerState, id: TaskId, node: TaskNode): void {
	s.tree.settled.set(id, node);
	s.tree.unloaded.add(id);
	relistNode(s, id);
	dropIfUnneeded(s, id);
}

/** Queue an ended task or a conversation for the sweep when nothing is listed below it. */
export function dropIfUnneeded(s: SchedulerState, node: Node): void {
	if (typeof node !== "string" && s.live.has(node)) return;
	if (s.tree.below.has(node)) return;
	s.tree.dropQueue.add(node);
	scheduleSweep(s);
}

/**
 * Sweep in a job of its own on the Session line, after the operation underway: a rejected commit, one with nothing to
 * write, and a read publish nothing, so the sweep at the end of `observeCommit` would not run for what they loaded.
 */
function scheduleSweep(s: SchedulerState): void {
	if (s.tree.sweepScheduled || s.closing) return;
	s.tree.sweepScheduled = true;
	s.session
		.readOnLine(async () => {
			s.tree.sweepScheduled = false;
			sweepDropped(s);
		})
		// Rejected only once the Session is closing or failed, when nothing is kept anyway.
		.catch(() => {});
}

/**
 * Drop the queued nodes that are still unneeded: not live, nothing listed below. Runs once a publication is fully
 * tracked, and as a job of its own on the line, never inside an operation: work a commit creates below a chain its
 * own callback loaded keeps that chain. A flat loop: unlisting already queued every node on the way up that lost its
 * last listed node.
 */
export function sweepDropped(s: SchedulerState): void {
	for (const node of s.tree.dropQueue) {
		// Queued again once its pins go.
		if (s.tree.below.has(node) || s.tree.pins.has(node)) continue;
		if (typeof node === "string") {
			s.tree.edges.delete(conversationOf(node));
			s.tree.roots.delete(conversationOf(node));
		} else if (!s.live.has(node)) {
			s.tree.settled.delete(node);
			s.tree.unloaded.delete(node);
		}
	}
	s.tree.dropQueue.clear();
}

/**
 * Keep `node`, which a chain load of the job on the line installed, until that job's commit is published or fails:
 * work it creates below the node needs it, and the sweep would drop it as unneeded before then.
 */
export function pinNode(s: SchedulerState, node: Node): void {
	s.tree.pins.set(node, (s.tree.pins.get(node) ?? 0) + 1);
	s.session.onJobEnd(() => {
		// Set above, and left only by the last of the closures it counts.
		const count = s.tree.pins.get(node)! - 1;
		if (count > 0) {
			s.tree.pins.set(node, count);
			return;
		}
		s.tree.pins.delete(node);
		dropIfUnneeded(s, node);
	});
}

/**
 * List `start` under its parent node in `below` while it is a live task or has nodes listed below it, and unlist it
 * otherwise; then its parent, as far up as that changes. So `below` holds exactly the tree around live work; a
 * parent that loses its last listed node is queued for the sweep. A loop, as ownership chains can be deeper than the
 * call stack.
 */
export function relistNode(s: SchedulerState, start: Node): void {
	let node: Node = start;
	for (;;) {
		const needed = (typeof node !== "string" && s.live.has(node)) || s.tree.below.has(node);
		let parent: Node | undefined;
		if (typeof node === "string") {
			const conversation = conversationOf(node);
			const owner = s.tree.edges.get(conversation);
			if (owner === null) {
				// An ownerless conversation is a root while it is needed.
				if (needed) s.tree.roots.add(conversation);
				else s.tree.roots.delete(conversation);
				return;
			}
			parent = owner;
		} else {
			const known = s.live.get(node) ?? s.tree.settled.get(node);
			if (known === undefined) return;
			parent = parentNode(known);
		}
		if (parent === undefined) return;
		if ((s.tree.below.get(parent)?.has(node) === true) === needed) return;
		if (needed) {
			const first = !s.tree.below.has(parent);
			addTo(s.tree.below, parent, node);
			if (!first) return;
		} else {
			deleteFrom(s.tree.below, parent, node);
			if (s.tree.below.has(parent)) return;
			dropIfUnneeded(s, parent);
		}
		node = parent;
	}
}

/** Whether the chain above `node` is loaded, without walking: known tasks outside `unloaded` have a loaded chain. */
export function isKnown(s: SchedulerState, node: Node): boolean {
	if (typeof node !== "string") {
		return (s.live.has(node) || s.tree.settled.has(node)) && !s.tree.unloaded.has(node);
	}
	const owner = s.tree.edges.get(conversationOf(node));
	return owner === null || (owner !== undefined && isKnown(s, owner));
}

/** Owner task of a conversation, `null` when ownerless, `undefined` while not loaded. */
export function edgeOf(s: SchedulerState, id: ConversationId, overlay?: Overlay): TaskId | null | undefined {
	if (overlay?.edges.has(id) === true) return overlay.edges.get(id);
	recordRead(s, conversationKey(id));
	return s.tree.edges.get(id);
}

export function knownNode(s: SchedulerState, id: TaskId, overlay?: Overlay): TaskNode | undefined {
	return overlay?.tasks.get(id) ?? s.live.get(id) ?? s.tree.settled.get(id);
}

/** Whether a live task's chain is not loaded yet: one `isIdle()` counts as inside every scope it may be in. */
export function hasLiveUnloaded(s: SchedulerState): boolean {
	for (const id of s.tree.unloaded) if (s.live.has(id)) return true;
	return false;
}
