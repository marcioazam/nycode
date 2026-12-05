/** Pure helpers over the ownership tree's nodes: conversation nodes, parents, overlays of staged records. */
import type { Transaction } from "../../../session/transaction.ts";
import type { ConversationId, TaskId } from "../../../types.ts";
import type { AnyTaskRecord, Node, StagedOverlay, TaskNode, Up } from "./types.ts";

/** The node of a conversation in the downward index: `c<id>`. */
export function conversationNode(id: ConversationId): Node {
	return `c${id}`;
}

/** The conversation a `c<id>` node stands for. */
export function conversationOf(node: `c${number}`): ConversationId {
	// A `c<id>` node is built from a conversation ID (`conversationNode`): the brand is restored here.
	return Number(node.slice(1)) as ConversationId;
}

/** The node a task hangs from: its owner task, or its conversation. */
export function parentNode(node: TaskNode): Node {
	return node.owner ?? conversationNode(node.conversationId);
}

/** Where a walk up from `node` continues: its owner task, or its conversation. */
export function parentOf(node: TaskNode): Up {
	return node.owner !== undefined
		? { kind: "task", task: node.owner }
		: { kind: "conversation", conversation: node.conversationId };
}

/** The immutable ownership fields of a record. */
export function nodeOf(record: AnyTaskRecord): TaskNode {
	return {
		conversationId: record.conversationId,
		...(record.owner === undefined ? {} : { owner: record.owner }),
		background: record.background,
	};
}

/** The candidate records and owner edges a transaction staged, as the overlay of ownership walks. */
export function overlayOf(tx: Transaction): StagedOverlay {
	const tasks = new Map<TaskId, AnyTaskRecord>(tx.stagedTasks().map((record) => [record.id, record]));
	const edges = new Map(tx.stagedConversations().map((record) => [record.id, record.owner?.taskId ?? null]));
	return { tasks, edges };
}

export function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
	const values = map.get(key);
	if (values === undefined) map.set(key, new Set([value]));
	else values.add(value);
}

export function deleteFrom<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
	const values = map.get(key);
	if (values === undefined) return;
	values.delete(value);
	if (values.size === 0) map.delete(key);
}
