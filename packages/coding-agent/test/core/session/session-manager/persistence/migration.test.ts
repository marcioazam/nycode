import { describe, expect, it } from "vitest";
import {
	type CompactionEntry,
	type FileEntry,
	migrateSessionEntries,
	type SessionHeader,
	type SessionMessageEntry,
} from "../../../../../src/core/session/session-manager.ts";

type LegacyCompactionEntry = Omit<CompactionEntry, "id" | "parentId" | "firstKeptEntryId"> & {
	id?: string;
	parentId?: string | null;
	firstKeptEntryIndex?: number;
	firstKeptEntryId?: string;
};

describe("migrateSessionEntries", () => {
	it("should add id/parentId to v1 entries", () => {
		const entries: FileEntry[] = [
			{ type: "session", id: "sess-1", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" },
			{ type: "message", timestamp: "2025-01-01T00:00:01Z", message: { role: "user", content: "hi", timestamp: 1 } },
			{
				type: "message",
				timestamp: "2025-01-01T00:00:02Z",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "hello" }],
					api: "test",
					provider: "test",
					model: "test",
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
					stopReason: "stop",
					timestamp: 2,
				},
			},
		] as FileEntry[];

		migrateSessionEntries(entries);

		// Header should have version set (v3 is current after hookMessage->custom migration)
		expect((entries[0] as any).version).toBe(3);

		// Entries should have id/parentId
		const msg1 = entries[1] as any;
		const msg2 = entries[2] as any;

		expect(msg1.id).toBeDefined();
		expect(msg1.id.length).toBe(8);
		expect(msg1.parentId).toBeNull();

		expect(msg2.id).toBeDefined();
		expect(msg2.id.length).toBe(8);
		expect(msg2.parentId).toBe(msg1.id);
	});

	it("should be idempotent (skip already migrated)", () => {
		const entries: FileEntry[] = [
			{ type: "session", id: "sess-1", version: 2, timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" },
			{
				type: "message",
				id: "abc12345",
				parentId: null,
				timestamp: "2025-01-01T00:00:01Z",
				message: { role: "user", content: "hi", timestamp: 1 },
			},
			{
				type: "message",
				id: "def67890",
				parentId: "abc12345",
				timestamp: "2025-01-01T00:00:02Z",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "hello" }],
					api: "test",
					provider: "test",
					model: "test",
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
					stopReason: "stop",
					timestamp: 2,
				},
			},
		] as FileEntry[];

		migrateSessionEntries(entries);

		// IDs should be unchanged
		expect((entries[1] as any).id).toBe("abc12345");
		expect((entries[2] as any).id).toBe("def67890");
		expect((entries[2] as any).parentId).toBe("abc12345");
	});

	it("should convert compaction firstKeptEntryIndex to firstKeptEntryId and delete the legacy field", () => {
		const header = { type: "session" as const, id: "sess-1", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" };
		const msg1 = {
			type: "message" as const,
			timestamp: "2025-01-01T00:00:01Z",
			message: { role: "user" as const, content: "first", timestamp: 1 },
		};
		const msg2 = {
			type: "message" as const,
			timestamp: "2025-01-01T00:00:02Z",
			message: { role: "user" as const, content: "kept", timestamp: 2 },
		};
		const compaction: LegacyCompactionEntry = {
			type: "compaction",
			timestamp: "2025-01-01T00:00:03Z",
			summary: "summary of earlier messages",
			firstKeptEntryIndex: 2,
			tokensBefore: 12000,
		};
		const msg3 = {
			type: "message" as const,
			timestamp: "2025-01-01T00:00:04Z",
			message: { role: "user" as const, content: "after compaction", timestamp: 3 },
		};
		const entries = [header, msg1, msg2, compaction, msg3] as unknown as FileEntry[];

		migrateSessionEntries(entries);

		const migratedHeader = entries[0] as SessionHeader;
		const migratedMsg1 = entries[1] as SessionMessageEntry;
		const migratedMsg2 = entries[2] as SessionMessageEntry;
		const migratedCompaction = entries[3] as LegacyCompactionEntry;
		const migratedMsg3 = entries[4] as SessionMessageEntry;

		expect(migratedHeader.version).toBe(3);
		expect(migratedCompaction.id).toBeDefined();
		expect(migratedCompaction.parentId).toBe(migratedMsg2.id);
		expect(migratedCompaction.firstKeptEntryId).toBe(migratedMsg2.id);
		expect(migratedCompaction.firstKeptEntryId).not.toBe(migratedMsg1.id);
		expect(Object.hasOwn(migratedCompaction, "firstKeptEntryIndex")).toBe(false);
		expect(migratedCompaction.firstKeptEntryIndex).toBeUndefined();
		expect(migratedMsg3.parentId).toBe(migratedCompaction.id);
	});

	it("should delete firstKeptEntryIndex without setting firstKeptEntryId when targeting header or out-of-range index", () => {
		const header = { type: "session" as const, id: "sess-1", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" };
		const msg1 = {
			type: "message" as const,
			timestamp: "2025-01-01T00:00:01Z",
			message: { role: "user" as const, content: "hi", timestamp: 1 },
		};
		const headerTargetCompaction: LegacyCompactionEntry = {
			type: "compaction",
			timestamp: "2025-01-01T00:00:02Z",
			summary: "points to session header",
			firstKeptEntryIndex: 0,
			tokensBefore: 1000,
		};
		const outOfRangeCompaction: LegacyCompactionEntry = {
			type: "compaction",
			timestamp: "2025-01-01T00:00:03Z",
			summary: "points past end",
			firstKeptEntryIndex: 99,
			tokensBefore: 2000,
		};
		const entries = [header, msg1, headerTargetCompaction, outOfRangeCompaction] as unknown as FileEntry[];

		migrateSessionEntries(entries);

		const migratedHeaderTarget = entries[2] as LegacyCompactionEntry;
		const migratedOutOfRange = entries[3] as LegacyCompactionEntry;

		expect(migratedHeaderTarget.firstKeptEntryId).toBeUndefined();
		expect(Object.hasOwn(migratedHeaderTarget, "firstKeptEntryIndex")).toBe(false);
		expect(migratedOutOfRange.firstKeptEntryId).toBeUndefined();
		expect(Object.hasOwn(migratedOutOfRange, "firstKeptEntryIndex")).toBe(false);
	});
});
