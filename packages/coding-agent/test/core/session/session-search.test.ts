import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionSearchIndex, toFtsQuery } from "../../../src/core/session/session-search.ts";

const hasSqlite = process.getBuiltinModule("node:sqlite") !== undefined;

describe("toFtsQuery", () => {
	it("quotes every word so punctuation is never FTS syntax", () => {
		expect(toFtsQuery('a "b" c*')).toBe('"a" """b""" "c*"');
		expect(toFtsQuery("   ")).toBe("");
	});
});

describe.skipIf(!hasSqlite)("SessionSearchIndex", () => {
	let root: string;
	let sessions: string;
	let index: SessionSearchIndex;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "session-search-"));
		sessions = join(root, "sessions");
		mkdirSync(sessions);
		index = new SessionSearchIndex(join(root, "index.sqlite"));
	});

	afterEach(() => {
		index.close();
		rmSync(root, { recursive: true, force: true });
	});

	const line = (value: unknown) => `${JSON.stringify(value)}\n`;
	const userMessage = (id: string, content: unknown) => ({
		type: "message",
		id,
		message: { role: "user", content },
	});

	it("finds text of a user message", () => {
		writeFileSync(join(sessions, "a.jsonl"), line(userMessage("m1", "the needle is here")));

		const hits = index.search(sessions, "needle");

		expect(hits).toHaveLength(1);
		expect(hits[0]?.entryId).toBe("m1");
		expect(hits[0]?.role).toBe("user");
	});

	it("indexes the other sessions when one file holds null lines and null content blocks", () => {
		writeFileSync(
			join(sessions, "corrupt.jsonl"),
			line(null) +
				line(7) +
				line({ type: "message", id: "x", message: null }) +
				line(userMessage("m2", [null, 3, { type: "text", text: "needle in a mixed block list" }])) +
				"{torn",
		);
		writeFileSync(join(sessions, "good.jsonl"), line(userMessage("m3", "another needle")));

		const hits = index.search(sessions, "needle");

		expect(hits.map((hit) => hit.entryId).sort()).toEqual(["m2", "m3"]);
	});
});
