// Records the storage backend tests seed: the root conversation and tasks of it.

import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { Storage } from "../../src/storage/types.ts";
import { commitWrites } from "../../src/testing/storage/commit-writes.ts";
import type { Seq, TaskId, TaskRecord } from "../../src/types.ts";
import { ROOT_CONVERSATION_ID } from "../../src/types.ts";

type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;

/** Commits the root conversation; resolves with its commit's seq. */
export function createRoot(storage: Storage): Promise<Seq> {
	return commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], BACKGROUND_CONTEXT);
}

/** A pending task of the root conversation at checkpoint `phase`. */
export function pendingTask(id: TaskId<JsonValue>, phase = "ready"): StoredTask {
	return {
		id,
		conversationId: ROOT_CONVERSATION_ID,
		kind: "test.task",
		version: 1,
		input: null,
		state: { status: "pending", checkpoint: { phase } },
		background: false,
		abortRequested: false,
	};
}

/** A completed task of the root conversation. */
export function terminalTask(id: TaskId<JsonValue>): StoredTask {
	return {
		id,
		conversationId: ROOT_CONVERSATION_ID,
		kind: "test.task",
		version: 1,
		input: null,
		state: { status: "terminal", outcome: { status: "completed", result: null } },
		background: false,
		abortRequested: false,
	};
}
