// What the storage conformance cases share: a root conversation, task and entry builders, the assertion facade and
// the receipt check every case's storage runs under.

import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { Storage } from "../../../storage/types.ts";
import {
	type ConversationId,
	type EntryId,
	type EntryRecord,
	ROOT_CONVERSATION_ID,
	type Seq,
	type TaskId,
	type TaskRecord,
} from "../../../types.ts";
import type { StorageConformanceAssertions, StorageConformanceCase, StorageConformanceOptions } from "../../types.ts";
import { commitWrites } from "../commit-writes.ts";

export const context = BACKGROUND_CONTEXT;
export type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;

export async function createRoot(storage: Storage): Promise<ConversationId> {
	await commitWrites(storage, [{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }], context);
	return ROOT_CONVERSATION_ID;
}

export function pendingTask(id: TaskId<JsonValue>, conversationId: ConversationId, phase = "ready") {
	return {
		id,
		conversationId,
		kind: "test.task",
		version: 1,
		input: { value: id },
		state: { status: "pending", checkpoint: { phase } },
		background: false,
		abortRequested: false,
	} satisfies StoredTask;
}

export function entry(
	id: EntryId,
	conversationId: ConversationId,
	kind = "message",
	extra: Partial<EntryRecord> = {},
): EntryRecord {
	return { id, conversationId, kind, ...extra };
}

export type ConformanceTest = (storage: Storage) => Promise<void>;

export type Identified = { readonly id: number };

export type AssertionResult = {
	toBe(expected: unknown): void;
	toBeDefined(): void;
	toBeGreaterThan(expected: number): void;
	toBeUndefined(): void;
	toEqual(expected: unknown): void;
	toHaveLength(expected: number): void;
	toMatchObject(expected: unknown): void;
	readonly rejects: { toThrow(messageIncludes: string): Promise<void> };
	readonly resolves: { toBe(expected: unknown): Promise<void> };
};

export function assertionFacade(assertions: StorageConformanceAssertions) {
	return (actual: unknown): AssertionResult => ({
		toBe: (expected) => assertions.strictEqual(actual, expected),
		toBeDefined: () => assertions.ok(actual !== undefined, "Expected value to be defined"),
		toBeGreaterThan: (expected) => assertions.greaterThan(actual as number, expected),
		toBeUndefined: () => assertions.strictEqual(actual, undefined),
		toEqual: (expected) => assertions.deepEqual(actual, expected),
		toHaveLength: (expected) => assertions.strictEqual((actual as { readonly length: unknown }).length, expected),
		toMatchObject: (expected) => assertions.partialDeepEqual(actual, expected),
		rejects: {
			toThrow: (messageIncludes) => assertions.rejects(Promise.resolve(actual), messageIncludes),
		},
		resolves: {
			toBe: async (expected) => assertions.strictEqual(await Promise.resolve(actual), expected),
		},
	});
}

/**
 * `storage` with every commit checked against the receipt contract: one `receive` per stored batch, in order, with
 * increasing seqs, all before the call settles.
 */
export function checkReceipts(storage: Storage, assertions: StorageConformanceAssertions): Storage {
	const commit: Storage["commit"] = async (batches, receive, commitContext) => {
		const seqs: Seq[] = [];
		let settled = false;
		const recording = (index: number, seq: Seq): void => {
			assertions.ok(!settled, "Storage.commit() received a batch after it settled");
			assertions.strictEqual(index, seqs.length);
			if (seqs.length > 0) assertions.greaterThan(seq, seqs.at(-1)!);
			seqs.push(seq);
			receive(index, seq);
		};
		try {
			const result = await storage.commit(batches, recording, commitContext);
			assertions.strictEqual(seqs.length, result.stored);
			return result;
		} finally {
			settled = true;
		}
	};
	return new Proxy(storage, {
		get(target, property) {
			if (property === "commit") return commit;
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

export function createCase(
	options: StorageConformanceOptions,
	name: string,
	test: ConformanceTest,
): StorageConformanceCase {
	return { name, run: () => options.withStorage((storage) => test(checkReceipts(storage, options.assertions))) };
}

/** The assertions a case group checks with. */
export type Expect = ReturnType<typeof assertionFacade>;
