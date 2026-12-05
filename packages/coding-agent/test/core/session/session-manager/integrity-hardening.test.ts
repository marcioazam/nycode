import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";

const HEADER = JSON.stringify({
	type: "session",
	version: 3,
	id: "integrity",
	timestamp: "2026-12-01T00:00:00.000Z",
	cwd: "/tmp",
});

function message(id: string, parentId: string | null, content: string, role: "user" | "toolResult" = "user") {
	const base = { type: "message", id, parentId, timestamp: "2026-12-01T00:00:01.000Z" };
	return role === "user"
		? { ...base, message: { role, content, timestamp: 1 } }
		: {
				...base,
				message: {
					role,
					toolCallId: "tc",
					toolName: "read",
					content: [{ type: "text", text: content }],
					isError: false,
					timestamp: 1,
				},
			};
}

describe("SessionManager integrity (U01-SESS-001..005, 016)", () => {
	let dir: string;
	let previousUmask: number;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "session-integrity-"));
		previousUmask = process.umask(0o022); // the modes below must not depend on the runner's umask
	});

	afterEach(() => {
		process.umask(previousUmask);
		rmSync(dir, { recursive: true, force: true });
	});

	const write = (name: string, lines: string[]) => {
		const file = join(dir, name);
		writeFileSync(file, `${lines.join("\n")}\n`);
		return file;
	};

	// 001: a parentId cycle made evictColdPayloads and appendContextEdit loop forever.
	it("terminates evictColdPayloads and appendContextEdit on a cyclic parent chain", () => {
		const file = write("cycle.jsonl", [
			HEADER,
			JSON.stringify(message("a", "b", "first")),
			JSON.stringify(message("b", "a", "second")),
		]);
		const session = SessionManager.open(file, dir);

		expect(session.evictColdPayloads(1)).toBe(0);
		expect(() => session.appendContextEdit("a", null)).not.toThrow();
		session.dispose();
	});

	// 002: a line that is valid JSON but not an entry crashed index building or poisoned the leaf.
	it("drops lines that parse but are not entries", () => {
		const file = write("junk.jsonl", [
			HEADER,
			"123",
			'"x"',
			"[]",
			"null",
			'{"foo":1}',
			JSON.stringify(message("m1", null, "real")),
			'{"type":"message"}',
		]);

		const session = SessionManager.open(file, dir, undefined, { readOnly: true });

		expect(session.getEntries().map((entry) => entry.id)).toEqual(["m1"]);
		expect(session.getLeafId()).toBe("m1");
	});

	// H-049: a `{"type":"message"}` line with an id but no usable `message` object survived parsing and
	// crashed `hasConversation` and the usage totals on `entry.message.role`.
	it("drops message entries whose message is not an object with a string role", () => {
		const file = write("malformed-message.jsonl", [
			HEADER,
			'{"type":"message","id":"bad1","parentId":null,"timestamp":"2026-12-01T00:00:01.000Z"}',
			'{"type":"message","id":"bad2","parentId":null,"timestamp":"2026-12-01T00:00:02.000Z","message":"x"}',
			'{"type":"message","id":"bad3","parentId":null,"timestamp":"2026-12-01T00:00:03.000Z","message":{"content":"no role"}}',
			JSON.stringify(message("m1", null, "real")),
		]);

		const session = SessionManager.open(file, dir, undefined, { readOnly: true });

		expect(session.getEntries().map((entry) => entry.id)).toEqual(["m1"]);
		expect(session.getLeafId()).toBe("m1");
		session.dispose();
	});

	// 003: opening read-only repaired the last line on disk.
	it("leaves the bytes of a read-only open untouched", () => {
		const content = `${HEADER}\n${JSON.stringify(message("m1", null, "tail"))}`;
		const file = join(dir, "readonly.jsonl");
		writeFileSync(file, content);

		SessionManager.open(file, dir, undefined, { readOnly: true }).dispose();

		expect(readFileSync(file, "utf8")).toBe(content);
	});

	// 004: session files and directories were created with the process umask (world-readable by default).
	describe.skipIf(process.platform === "win32")("modes", () => {
		it("creates the session directory 0700 and the first file 0600", () => {
			const sessionDir = join(dir, "fresh", "sessions");
			const session = SessionManager.create("/tmp", sessionDir);
			session.appendMessage({ role: "user", content: "hi", timestamp: 1 });
			session.dispose();

			expect(statSync(sessionDir).mode & 0o777).toBe(0o700);
			const file = session.getSessionFile();
			expect(file).toBeDefined();
			expect(statSync(file ?? "").mode & 0o777).toBe(0o600);
		});

		it("creates a forked session file 0600", () => {
			const source = write("source.jsonl", [HEADER, JSON.stringify(message("m1", null, "hi"))]);

			const forked = SessionManager.forkFrom(source, "/tmp", join(dir, "forks"));
			forked.dispose();

			expect(statSync(forked.getSessionFile() ?? "").mode & 0o777).toBe(0o600);
		});
	});

	// 005: swapped lines on disk made rehydrateEntry return another entry's payload.
	it("keeps the stub when the tracked slice holds another entry", () => {
		const session = SessionManager.create("/tmp", dir);
		session.appendMessage({ role: "user", content: "hi", timestamp: 1 });
		const first = session.appendMessage({
			role: "toolResult",
			toolCallId: "tc",
			toolName: "read",
			content: [{ type: "text", text: "A".repeat(200) }],
			isError: false,
			timestamp: 1,
		});
		const second = session.appendMessage({
			role: "toolResult",
			toolCallId: "tc",
			toolName: "read",
			content: [{ type: "text", text: "B".repeat(200) }],
			isError: false,
			timestamp: 1,
		});
		const kept = session.appendMessage({ role: "user", content: "next", timestamp: 1 });
		session.appendCompaction("summary", kept, 1000);
		expect(session.evictColdPayloads(1)).toBeGreaterThan(0);

		const file = session.getSessionFile() ?? "";
		const lines = readFileSync(file, "utf8").split("\n");
		const i = lines.findIndex((line) => line.includes(`"id":"${first}"`));
		const j = lines.findIndex((line) => line.includes(`"id":"${second}"`));
		expect(lines[i]?.length).toBe(lines[j]?.length);
		[lines[i], lines[j]] = [lines[j] ?? "", lines[i] ?? ""];
		writeFileSync(file, lines.join("\n"));

		const entry = session.rehydrateEntry(first);

		expect(entry?.id).toBe(first);
		expect(JSON.stringify(entry)).not.toContain("B".repeat(200));
		expect(JSON.stringify(entry)).not.toContain("A".repeat(200));
	});

	// 016: forking a v1 file wrote a v3 header over entries that were never migrated (no ids).
	it("migrates a legacy source before forking it", () => {
		const source = write("v1.jsonl", [
			JSON.stringify({ type: "session", id: "legacy", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" }),
			JSON.stringify({
				type: "message",
				timestamp: "2026-01-01T00:00:01.000Z",
				message: { role: "user", content: "one", timestamp: 1 },
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-01-01T00:00:02.000Z",
				message: { role: "user", content: "two", timestamp: 2 },
			}),
		]);

		const forked = SessionManager.forkFrom(source, "/tmp", join(dir, "forks"));
		forked.dispose();

		const entries = forked.getEntries();
		expect(entries).toHaveLength(2);
		expect(entries[0]?.parentId).toBeNull();
		expect(entries[1]?.parentId).toBe(entries[0]?.id);
		expect(readdirSync(join(dir, "forks")).filter((name) => name.endsWith(".jsonl"))).toHaveLength(1);
	});
});
