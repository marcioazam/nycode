/** The ownership memberships a commit writes (group commit §4.2). */
import { INTENT_KEY, ownedKey, ROOTS_KEY, taskKey } from "../../../session/keys.ts";
import type { Transaction } from "../../../session/transaction.ts";
import type { ConversationId, ConversationRecord } from "../../../types.ts";
import { NO_KEYS } from "../model/constants.ts";
import { conversationOf, overlayOf, parentNode, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { intentChanges } from "../model/task-records.ts";
import type { AnyTaskRecord, Node, Overlay, TaskNode } from "../model/types.ts";
import { loadChain } from "./chain-loading.ts";
import { edgeOf } from "./tree-index.ts";

/**
 * The ownership memberships a commit's task and conversation changes write (group commit §4.2), at its admission on
 * the line: for each task created or made terminal, every node from its parent up to and including the nearest live
 * task, or the root conversation, and then the roots too, conservatively, as a pending end may unlist the root a
 * creation finds listed; for each conversation created under a task, that task; and the intent set when
 * a change sets, upgrades, or clears a mark or a held or ended outcome other than `completed`. Loads the chains it
 * walks; the nodes it installs stay until the commit is published.
 */
export function membershipKeys(s: SchedulerState, tx: Transaction): readonly string[] | Promise<readonly string[]> {
	const tasks = tx.stagedTasks();
	const conversations = tx.stagedConversations();
	if (tasks.length === 0 && conversations.every((record) => record.owner === undefined)) return NO_KEYS;
	return stagedMembershipKeys(s, tx, tasks, conversations);
}

async function stagedMembershipKeys(
	s: SchedulerState,
	tx: Transaction,
	tasks: readonly AnyTaskRecord[],
	conversations: readonly ConversationRecord[],
): Promise<readonly string[]> {
	const keys = new Set<string>();
	const overlay = overlayOf(tx);
	const created = new Set(tx.createdTaskIds());
	const reached = new Map<string, ConversationId | undefined>();
	for (const record of tasks) {
		if (intentChanges(s.live.get(record.id), record)) keys.add(INTENT_KEY);
		if (!created.has(record.id) && record.state.status !== "terminal") continue;
		await loadChain(s, parentOf(record), overlay);
		if ((await chainKeys(s, parentNode(record), overlay, keys, reached)) !== undefined) keys.add(ROOTS_KEY);
	}
	for (const conversation of conversations) {
		const owner = conversation.owner?.taskId;
		if (owner === undefined) continue;
		await loadChain(s, { kind: "task", task: owner }, overlay);
		await chainKeys(s, owner, overlay, keys, reached);
	}
	return [...keys];
}

/**
 * Add the memberships from `start` up to and including the nearest live task, or the root conversation, which it
 * returns. `reached` keeps, per node walked, where its walk ended, so a chain several tasks of a commit share is
 * walked once. Whether an ancestor is live can change under a pending commit, so it is read after a touch of the
 * ancestor's record: a pending end must not stop the chain early. Ownership fields are immutable, so not keyed.
 */
async function chainKeys(
	s: SchedulerState,
	start: Node,
	overlay: Overlay,
	keys: Set<string>,
	reached: Map<string, ConversationId | undefined>,
): Promise<ConversationId | undefined> {
	const walked: string[] = [];
	let root: ConversationId | undefined;
	let node: Node | null | undefined = start;
	while (node !== undefined && node !== null) {
		const key = ownedKey(node);
		// Walked up from here already, for another task of the commit.
		if (reached.has(key)) {
			root = reached.get(key);
			break;
		}
		keys.add(key);
		walked.push(key);
		if (typeof node === "string") {
			const conversation = conversationOf(node);
			node = edgeOf(s, conversation, overlay);
			if (node === null) root = conversation;
			continue;
		}
		let record: AnyTaskRecord | undefined = overlay.tasks.get(node);
		if (record === undefined) {
			const gate = s.session.touch(taskKey(node));
			if (gate !== undefined) {
				await gate;
				// It may have ended meanwhile, and its node been swept: load the chain above it again.
				await loadChain(s, { kind: "task", task: node }, overlay);
			}
			record = s.live.get(node);
		}
		if (record !== undefined && record.state.status !== "terminal") break;
		const above: TaskNode | undefined = record ?? s.tree.settled.get(node);
		node = above === undefined ? undefined : parentNode(above);
	}
	for (const key of walked) reached.set(key, root);
	return root;
}
