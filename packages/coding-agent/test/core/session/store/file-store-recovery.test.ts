import { appendFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionMessageEntry } from "../../../../src/core/session/entries/entry-types.ts";
import { LocalFileSessionStore } from "../../../../src/core/session/store/file-store.ts";

const key = { projectKey: "proj", sessionId: "s1" } as const;

function user(id: string, text: string): SessionMessageEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-11-30T00:00:00.000Z",
		message: { role: "user", content: text, timestamp: 1_764_460_800_000 },
	};
}

describe("LocalFileSessionStore recovery", () => {
	let dir: string;
	let store: LocalFileSessionStore;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "file-store-recovery-"));
		store = new LocalFileSessionStore({ baseDir: dir });
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const projectDir = () => join(dir, "proj");
	const transcript = () => join(projectDir(), "s1.jsonl");
	const sidecar = () => join(projectDir(), "s1.summary.json");

	it("loads the intact entries around a corrupt line instead of failing the whole session", async () => {
		await store.append(key, [user("a", "first")]);
		appendFileSync(transcript(), "{not json\n[1]\n7\n");
		await store.append(key, [user("b", "second")]);

		const loaded = await store.load(key);

		expect(loaded?.map((entry) => entry.id)).toEqual(["a", "b"]);
	});

	it("starts the next batch on a fresh line after a torn last line", async () => {
		await store.append(key, [user("a", "first")]);
		appendFileSync(transcript(), '{"type":"message","id":"torn"');
		await store.append(key, [user("b", "second")]);

		const loaded = await store.load(key);

		expect(loaded?.map((entry) => entry.id)).toEqual(["a", "b"]);
	});

	it("lists summaries although one transcript is corrupt", async () => {
		await store.append(key, [user("a", "first")]);
		writeFileSync(join(projectDir(), "s2.jsonl"), `${JSON.stringify(user("c", "other"))}\n{torn`);

		const summaries = await store.listSessionSummaries("proj");

		expect(summaries.map((summary) => summary.sessionId).sort()).toEqual(["s1", "s2"]);
	});

	it("treats a sidecar of the wrong shape as absent and keeps appending", async () => {
		await store.append(key, [user("a", "first")]);
		writeFileSync(sidecar(), JSON.stringify({ sessionId: "s1", projectKey: "proj", mtime: 1, data: null }));

		await store.append(key, [user("b", "second")]);

		const [summary] = await store.listSessionSummaries("proj");
		expect(summary?.data.messageCount).toBe(2);
		expect(summary?.data.firstMessage).toBe("first");
	});

	it("rebuilds the summary from the whole transcript when the sidecar was lost", async () => {
		await store.append(key, [user("a", "first"), user("b", "second")]);
		rmSync(sidecar());

		await store.append(key, [user("c", "third")]);

		const [summary] = await store.listSessionSummaries("proj");
		expect(summary?.data.messageCount).toBe(3);
		expect(summary?.data.firstMessage).toBe("first");
		expect(readdirSync(projectDir()).filter((name) => name.includes(".tmp."))).toEqual([]);
	});
});
