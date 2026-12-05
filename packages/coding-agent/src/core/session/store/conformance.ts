/**
 * Official 14-contract behavioral conformance suite for `SessionStore` implementations.
 */

import { isDeepStrictEqual } from "node:util";
import type { SessionHeader, SessionInfoEntry, SessionMessageEntry } from "../entries/entry-types.ts";
import { foldSessionSummary } from "./summary.ts";
import type { SessionKey, SessionStore, SessionStoreEntry } from "./types.ts";

export interface SessionStoreConformanceOptions {
	/** Optional cleanup hook invoked after each contract. */
	readonly cleanup?: (store: SessionStore) => Promise<void> | void;
}

export interface ConformanceContractResult {
	readonly id: number;
	readonly name: string;
	readonly status: "passed" | "skipped";
}

const MIN_EPOCH_MS = 1_000_000_000_000;

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) {
		throw new Error(`SessionStore conformance failure: ${message}`);
	}
}

function makeHeader(id: string, cwd = "/work/project", parentSession?: string): SessionHeader {
	return {
		type: "session",
		version: 3,
		id,
		timestamp: "2026-11-30T00:00:00.000Z",
		cwd,
		...(parentSession !== undefined ? { parentSession } : {}),
	};
}

function makeUserMessage(
	id: string,
	parentId: string | null,
	text: string,
	timestampMs = 1_764_460_800_000,
): SessionMessageEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(timestampMs).toISOString(),
		message: {
			role: "user",
			content: [{ type: "text", text }],
			timestamp: timestampMs,
		},
	};
}

function makeCustomEntry(id: string, parentId: string | null, data: unknown): SessionStoreEntry {
	return {
		type: "custom",
		id,
		parentId,
		timestamp: "2026-11-30T00:01:00.000Z",
		customType: "conformance",
		data,
	};
}

function makeSessionInfo(id: string, parentId: string | null, name: string): SessionInfoEntry {
	return {
		type: "session_info",
		id,
		parentId,
		timestamp: "2026-11-30T00:02:00.000Z",
		name,
	};
}

/** Canonicalizes plain objects with sorted keys so JSONB key reordering stays deep-equal. */
function canonicalizeJson(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(canonicalizeJson);
	}
	if (value !== null && typeof value === "object") {
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(value as Record<string, unknown>).sort()) {
			const field = (value as Record<string, unknown>)[key];
			if (field !== undefined) {
				sorted[key] = canonicalizeJson(field);
			}
		}
		return sorted;
	}
	return value;
}

function assertEntriesEqual(
	actual: readonly SessionStoreEntry[] | null,
	expected: readonly SessionStoreEntry[],
	label: string,
): void {
	assert(actual !== null, `${label}: expected entries array, received null`);
	assert(
		isDeepStrictEqual(canonicalizeJson(actual), canonicalizeJson(expected)),
		`${label}: entries mismatch.\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`,
	);
}

interface ContractCase {
	readonly id: number;
	readonly name: string;
	readonly requires?: keyof SessionStore;
	readonly run: (store: SessionStore) => Promise<void>;
}

const CONTRACTS: readonly ContractCase[] = [
	{
		id: 1,
		name: "append_load_round_trip",
		async run(store) {
			const key: SessionKey = { projectKey: "proj-1", sessionId: "sess-1" };
			const entries: SessionStoreEntry[] = [
				makeHeader("sess-1", "/tmp/proj-1"),
				makeUserMessage("m1", null, "hello world"),
				makeCustomEntry("c1", "m1", { z: 1, a: { nested: [true, null, "unicodé"] } }),
			];
			await store.append(key, entries);
			const loaded = await store.load(key);
			assertEntriesEqual(loaded, entries, "contract 1");
		},
	},
	{
		id: 2,
		name: "load_nonexistent_returns_null",
		async run(store) {
			const missingMain = await store.load({ projectKey: "no-proj", sessionId: "no-sess" });
			assert(missingMain === null, `contract 2: missing main expected null, got ${JSON.stringify(missingMain)}`);
			const missingSub = await store.load({ projectKey: "no-proj", sessionId: "no-sess", subpath: "subagents/a1" });
			assert(missingSub === null, `contract 2: missing subpath expected null, got ${JSON.stringify(missingSub)}`);
		},
	},
	{
		id: 3,
		name: "multiple_appends_preserve_order",
		async run(store) {
			const key: SessionKey = { projectKey: "proj-3", sessionId: "sess-3" };
			const batch1: SessionStoreEntry[] = [makeHeader("sess-3"), makeUserMessage("m1", null, "first")];
			const batch2: SessionStoreEntry[] = [makeUserMessage("m2", "m1", "second")];
			const batch3: SessionStoreEntry[] = [makeUserMessage("m3", "m2", "third")];
			await store.append(key, batch1);
			await store.append(key, batch2);
			await store.append(key, batch3);
			assertEntriesEqual(await store.load(key), [...batch1, ...batch2, ...batch3], "contract 3");
		},
	},
	{
		id: 4,
		name: "append_empty_is_noop",
		async run(store) {
			const emptyKey: SessionKey = { projectKey: "proj-4", sessionId: "sess-empty" };
			await store.append(emptyKey, []);
			assert((await store.load(emptyKey)) === null, "contract 4: append([]) must not create a nonexistent session");
			if (store.listSessions) {
				const listed = await store.listSessions("proj-4");
				assert(listed.length === 0, "contract 4: append([]) must not appear in listSessions");
			}
			const existingKey: SessionKey = { projectKey: "proj-4", sessionId: "sess-real" };
			const entries: SessionStoreEntry[] = [makeHeader("sess-real")];
			await store.append(existingKey, entries);
			await store.append(existingKey, []);
			assertEntriesEqual(await store.load(existingKey), entries, "contract 4 existing");
		},
	},
	{
		id: 5,
		name: "subpath_isolated_from_main",
		async run(store) {
			const mainKey: SessionKey = { projectKey: "proj-5", sessionId: "sess-5" };
			const subA: SessionKey = { projectKey: "proj-5", sessionId: "sess-5", subpath: "subagents/a" };
			const subB: SessionKey = { projectKey: "proj-5", sessionId: "sess-5", subpath: "subagents/b" };
			const mainEntries: SessionStoreEntry[] = [makeHeader("sess-5"), makeUserMessage("m1", null, "main")];
			const subAEntries: SessionStoreEntry[] = [makeUserMessage("sa1", null, "sub-a")];
			const subBEntries: SessionStoreEntry[] = [makeUserMessage("sb1", null, "sub-b")];
			await store.append(mainKey, mainEntries);
			await store.append(subA, subAEntries);
			await store.append(subB, subBEntries);
			assertEntriesEqual(await store.load(mainKey), mainEntries, "contract 5 main");
			assertEntriesEqual(await store.load(subA), subAEntries, "contract 5 subA");
			assertEntriesEqual(await store.load(subB), subBEntries, "contract 5 subB");
		},
	},
	{
		id: 6,
		name: "project_key_isolation",
		async run(store) {
			const keyA: SessionKey = { projectKey: "proj-a", sessionId: "shared-id" };
			const keyB: SessionKey = { projectKey: "proj-b", sessionId: "shared-id" };
			const entriesA: SessionStoreEntry[] = [makeHeader("shared-id", "/a"), makeUserMessage("m1", null, "from A")];
			const entriesB: SessionStoreEntry[] = [makeHeader("shared-id", "/b"), makeUserMessage("m1", null, "from B")];
			await store.append(keyA, entriesA);
			await store.append(keyB, entriesB);
			assertEntriesEqual(await store.load(keyA), entriesA, "contract 6 A");
			assertEntriesEqual(await store.load(keyB), entriesB, "contract 6 B");
		},
	},
	{
		id: 7,
		name: "list_sessions_mtime_epoch_ms",
		requires: "listSessions",
		async run(store) {
			assert((await store.listSessions!("missing-proj")).length === 0, "contract 7: unknown project must return []");
			await store.append({ projectKey: "proj-7", sessionId: "s1" }, [makeHeader("s1")]);
			await store.append({ projectKey: "proj-7", sessionId: "s2" }, [makeHeader("s2")]);
			const listed = await store.listSessions!("proj-7");
			const ids = listed.map((item) => item.sessionId).sort();
			assert(isDeepStrictEqual(ids, ["s1", "s2"]), `contract 7: unexpected session ids ${JSON.stringify(ids)}`);
			for (const item of listed) {
				assert(
					typeof item.mtime === "number" && Number.isFinite(item.mtime) && item.mtime > MIN_EPOCH_MS,
					`contract 7: mtime must be epoch-ms (> 1e12), got ${String(item.mtime)}`,
				);
			}
		},
	},
	{
		id: 8,
		name: "list_sessions_excludes_subpaths",
		requires: "listSessions",
		async run(store) {
			await store.append({ projectKey: "proj-8", sessionId: "s1" }, [makeHeader("s1")]);
			await store.append({ projectKey: "proj-8", sessionId: "s1", subpath: "subagents/1" }, [
				makeUserMessage("u1", null, "sub1"),
			]);
			await store.append({ projectKey: "proj-8", sessionId: "s-only-sub", subpath: "subagents/2" }, [
				makeUserMessage("u2", null, "sub2"),
			]);
			const listed = await store.listSessions!("proj-8");
			assert(
				isDeepStrictEqual(
					listed.map((i) => i.sessionId),
					["s1"],
				),
				`contract 8: listSessions must exclude subpaths, got ${JSON.stringify(listed)}`,
			);
		},
	},
	{
		id: 9,
		name: "delete_main_idempotent",
		requires: "delete",
		async run(store) {
			const key: SessionKey = { projectKey: "proj-9", sessionId: "s1" };
			await store.append(key, [makeHeader("s1")]);
			await store.delete!(key);
			assert((await store.load(key)) === null, "contract 9: load after delete must be null");
			if (store.listSessions) {
				assert((await store.listSessions("proj-9")).length === 0, "contract 9: deleted session must not be listed");
			}
			// Idempotent repeat delete and delete of nonexistent session.
			await store.delete!(key);
			await store.delete!({ projectKey: "proj-9", sessionId: "never-existed" });
		},
	},
	{
		id: 10,
		name: "delete_main_cascades_subkeys",
		requires: "delete",
		async run(store) {
			const main: SessionKey = { projectKey: "proj-10", sessionId: "s1" };
			const sub1: SessionKey = { projectKey: "proj-10", sessionId: "s1", subpath: "subagents/1" };
			const sub2: SessionKey = { projectKey: "proj-10", sessionId: "s1", subpath: "subagents/2" };
			const sibling: SessionKey = { projectKey: "proj-10", sessionId: "s2" };
			const otherProj: SessionKey = { projectKey: "proj-10-other", sessionId: "s1" };
			await store.append(main, [makeHeader("s1")]);
			await store.append(sub1, [makeUserMessage("u1", null, "a")]);
			await store.append(sub2, [makeUserMessage("u2", null, "b")]);
			await store.append(sibling, [makeHeader("s2")]);
			await store.append(otherProj, [makeHeader("s1")]);

			await store.delete!(main);

			assert((await store.load(main)) === null, "contract 10: main must be deleted");
			assert((await store.load(sub1)) === null, "contract 10: sub1 must cascade-delete");
			assert((await store.load(sub2)) === null, "contract 10: sub2 must cascade-delete");
			assert((await store.load(sibling)) !== null, "contract 10: sibling session must remain");
			assert((await store.load(otherProj)) !== null, "contract 10: other project must remain");
		},
	},
	{
		id: 11,
		name: "delete_subpath_only",
		requires: "delete",
		async run(store) {
			const main: SessionKey = { projectKey: "proj-11", sessionId: "s1" };
			const subA: SessionKey = { projectKey: "proj-11", sessionId: "s1", subpath: "subagents/a" };
			const subB: SessionKey = { projectKey: "proj-11", sessionId: "s1", subpath: "subagents/b" };
			await store.append(main, [makeHeader("s1")]);
			await store.append(subA, [makeUserMessage("a1", null, "a")]);
			await store.append(subB, [makeUserMessage("b1", null, "b")]);

			await store.delete!(subA);

			assert((await store.load(subA)) === null, "contract 11: deleted subpath must be null");
			assert((await store.load(main)) !== null, "contract 11: main must remain after subpath delete");
			assert((await store.load(subB)) !== null, "contract 11: sibling subpath must remain");
		},
	},
	{
		id: 12,
		name: "list_subkeys_scoped_to_session",
		requires: "listSubkeys",
		async run(store) {
			await store.append({ projectKey: "proj-12", sessionId: "s1", subpath: "subagents/a" }, [
				makeUserMessage("a", null, "a"),
			]);
			await store.append({ projectKey: "proj-12", sessionId: "s1", subpath: "subagents/b" }, [
				makeUserMessage("b", null, "b"),
			]);
			await store.append({ projectKey: "proj-12", sessionId: "s2", subpath: "subagents/c" }, [
				makeUserMessage("c", null, "c"),
			]);
			await store.append({ projectKey: "proj-12-other", sessionId: "s1", subpath: "subagents/d" }, [
				makeUserMessage("d", null, "d"),
			]);
			const listed = (await store.listSubkeys!({ projectKey: "proj-12", sessionId: "s1" })).sort();
			assert(
				isDeepStrictEqual(listed, ["subagents/a", "subagents/b"]),
				`contract 12: unexpected subkeys ${JSON.stringify(listed)}`,
			);
		},
	},
	{
		id: 13,
		name: "list_subkeys_excludes_main_and_empty",
		requires: "listSubkeys",
		async run(store) {
			assert(
				(await store.listSubkeys!({ projectKey: "proj-13", sessionId: "missing" })).length === 0,
				"contract 13: missing session must have [] subkeys",
			);
			await store.append({ projectKey: "proj-13", sessionId: "s1" }, [makeHeader("s1")]);
			assert(
				(await store.listSubkeys!({ projectKey: "proj-13", sessionId: "s1" })).length === 0,
				"contract 13: main transcript must not appear in listSubkeys",
			);
		},
	},
	{
		id: 14,
		name: "list_session_summaries_contract",
		requires: "listSessionSummaries",
		async run(store) {
			assert(
				(await store.listSessionSummaries!("proj-14-missing")).length === 0,
				"contract 14: unknown project must return []",
			);
			const key: SessionKey = { projectKey: "proj-14", sessionId: "s1" };
			const batch1: SessionStoreEntry[] = [
				makeHeader("s1", "/work/app", "/work/parent.jsonl"),
				makeUserMessage("u1", null, "initial prompt", 1_764_460_800_000),
			];
			const batch2: SessionStoreEntry[] = [
				makeUserMessage("u2", "u1", "follow up", 1_764_460_900_000),
				makeSessionInfo("i1", "u2", "My Renamed Session"),
			];
			await store.append(key, batch1);
			await store.append(key, batch2);
			// Subpath appends must not mutate summary or create a summary entry.
			await store.append({ projectKey: "proj-14", sessionId: "s1", subpath: "subagents/1" }, [
				makeUserMessage("su1", null, "subagent prompt", 1_764_461_000_000),
			]);
			await store.append({ projectKey: "proj-14", sessionId: "sub-only", subpath: "subagents/2" }, [
				makeUserMessage("su2", null, "orphan subagent"),
			]);

			const summaries = await store.listSessionSummaries!("proj-14");
			assert(summaries.length === 1, `contract 14: expected 1 summary, got ${summaries.length}`);
			const record = summaries[0];
			const expectedFolded = foldSessionSummary(undefined, key, [...batch1, ...batch2], record.mtime);

			assert(record.sessionId === "s1", "contract 14: sessionId mismatch");
			assert(record.mtime > MIN_EPOCH_MS, `contract 14: summary mtime must be epoch-ms, got ${record.mtime}`);
			assert(
				isDeepStrictEqual(canonicalizeJson(record.data), canonicalizeJson(expectedFolded.data)),
				`contract 14: summary data mismatch.\nExpected: ${JSON.stringify(expectedFolded.data)}\nActual: ${JSON.stringify(record.data)}`,
			);

			if (store.listSessions) {
				const listed = await store.listSessions("proj-14");
				const match = listed.find((item) => item.sessionId === "s1");
				assert(match !== undefined, "contract 14: main session missing from listSessions");
				assert(
					record.mtime >= match.mtime,
					`contract 14: summary.mtime (${record.mtime}) must be >= listSessions mtime (${match.mtime})`,
				);
			}

			if (store.delete) {
				await store.delete(key);
				const afterDelete = await store.listSessionSummaries!("proj-14");
				assert(afterDelete.length === 0, "contract 14: delete must clear session summary");
			}
		},
	},
];

/**
 * Execute all 14 behavioral conformance contracts against stores produced by `makeStore`.
 * Optional method contracts are skipped when the store does not implement the method.
 */
export async function runSessionStoreConformance(
	makeStore: () => Promise<SessionStore> | SessionStore,
	options: SessionStoreConformanceOptions = {},
): Promise<ConformanceContractResult[]> {
	const results: ConformanceContractResult[] = [];
	for (const contract of CONTRACTS) {
		const store = await makeStore();
		try {
			if (contract.requires && typeof store[contract.requires] !== "function") {
				results.push({ id: contract.id, name: contract.name, status: "skipped" });
				continue;
			}
			await contract.run(store);
			results.push({ id: contract.id, name: contract.name, status: "passed" });
		} finally {
			await options.cleanup?.(store);
		}
	}
	return results;
}
