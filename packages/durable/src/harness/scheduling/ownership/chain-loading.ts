/** Loading owner chains from storage into the ownership index, on the Session line. */
import type { ConversationId, TaskId } from "../../../types.ts";
import { scanAll } from "../../util.ts";
import { scheduleReconcile } from "../coordination/triggers.ts";
import { SCAN_PAGE_SIZE } from "../model/constants.ts";
import { conversationNode, nodeOf, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import type { Overlay, TaskNode, Up } from "../model/types.ts";
import { edgeOf, hasLiveUnloaded, pinNode, setEdge, settleNode } from "./tree-index.ts";

/**
 * Load the owner chains of the tasks in `unloaded` and, with `queued`, of every conversation with queued inputs,
 * on the Session line; returns the latter. Reads through the line's Storage, so it may run inside a commit callback.
 */
export async function loadScopes(s: SchedulerState, queued: boolean): Promise<ConversationId[]> {
	for (const id of [...s.tree.unloaded]) {
		// An earlier load in this loop may have passed it.
		if (s.tree.unloaded.has(id)) await loadChain(s, { kind: "task", task: id });
	}
	if (!queued) return [];
	// A scan, which cannot be keyed: it waits for every unpublished commit.
	const submissions = await scanAll((cursor) =>
		s.session.lineStorage.scanSubmissions({ status: "queued" }, SCAN_PAGE_SIZE, cursor, s.context),
	);
	const inputs = submissions.filter((submission) => submission.type === "input");
	const conversations = [...new Set(inputs.map((submission) => submission.conversationId))];
	for (const id of conversations) await loadChain(s, { kind: "conversation", conversation: id });
	return conversations;
}

/**
 * Load the owner edges and task nodes from `start` up to its ownerless root. A known task outside `unloaded` ends the
 * walk, as its chain is loaded; the `unloaded` tasks passed have a loaded chain afterwards. Loading a node can reveal
 * a cancelled owner, so it makes the next reconcile derive cascade marks. The nodes it installs stay until the job's
 * commit is published (`pinNode()`).
 */
export async function loadChain(s: SchedulerState, start: Up, overlay?: Overlay): Promise<void> {
	const passed: TaskId[] = [];
	let installed = false;
	let at: Up | undefined = start;
	try {
		while (at !== undefined) {
			if (at.kind === "task") {
				const id: TaskId = at.task;
				let node: TaskNode | undefined = s.live.get(id) ?? s.tree.settled.get(id);
				// Created in this commit: the load from its own record covers what is above it.
				if (node === undefined && overlay?.tasks.has(id) === true) break;
				if (node !== undefined && !s.tree.unloaded.has(id)) break;
				if (node === undefined) {
					// Through the line's Storage: a task whose creation or end is not published yet waits for it.
					const record = await s.session.lineStorage.task(id, s.context);
					if (record === undefined) return;
					node = nodeOf(record);
					if (record.state.status === "terminal") {
						settleNode(s, id, node);
						pinNode(s, id);
						installed = true;
					}
					// A loaded node can reveal a cancelling owner: the next reconcile derives marks again.
					scheduleReconcile(s);
				}
				passed.push(id);
				at = parentOf(node);
			} else {
				let edge = edgeOf(s, at.conversation, overlay);
				if (edge === undefined) {
					// Through the line's Storage: a conversation whose creation is not published yet waits for it, so a missing
					// record is never mistaken for an ownerless one.
					const record = await s.session.lineStorage.conversation(at.conversation, s.context);
					edge = record?.owner?.taskId ?? null;
					setEdge(s, at.conversation, edge);
					pinNode(s, conversationNode(at.conversation));
					installed = true;
					// A loaded node can reveal a cancelling owner: the next reconcile derives marks again.
					scheduleReconcile(s);
				}
				at = edge === null ? undefined : { kind: "task", task: edge };
			}
		}
	} finally {
		// `isIdle()` counts a live task whose chain is not loaded as inside every scope it may be in: what this load
		// resolved, also when it stopped early, can make such a scope idle without a task change below it.
		if (passed.some((id) => s.live.has(id)) || (installed && hasLiveUnloaded(s))) {
			s.tree.unknownsChanged = true;
			// A waiter such a task held is checked again at the pass's end, also when this load was not a reconcile's.
			scheduleReconcile(s);
		}
	}
	for (const id of passed) s.tree.unloaded.delete(id);
}

/** Load the chains a region walks, again after it waited: what was published meanwhile may list new work. */
export const reloadScopes = (s: SchedulerState) => (): Promise<unknown> => loadScopes(s, false);
