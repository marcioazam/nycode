// Read dedup (NYCODE_READ_DEDUP, ZCode audit finding 09) and read-before-edit (NYCODE_READ_BEFORE_EDIT, finding 24),
// which share the per-session read record in src/core/tools/read/file-read-state.ts.

import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TextContent, ToolResultMessage } from "@nycode/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "../../../../src/core/extensions/types.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { createEditToolDefinition } from "../../../../src/core/tools/file-mutation/edit.ts";
import { createWriteToolDefinition } from "../../../../src/core/tools/file-mutation/write.ts";
import { hasVisibleUnchangedRead, recordRead, recordWrite } from "../../../../src/core/tools/read/file-read-state.ts";
import { createReadToolDefinition, READ_UNCHANGED_STUB } from "../../../../src/core/tools/read/read.ts";
import { createBashToolDefinition } from "../../../../src/core/tools/shell/bash.ts";

let dir: string;
let file: string;
let session: SessionManager;
let ctx: ExtensionToolContext;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-read-state-"));
	file = join(dir, "a.txt");
	writeFileSync(file, "one\ntwo\nthree\n");
	session = SessionManager.inMemory(dir);
	// The tools only use cwd and sessionManager from the context.
	ctx = { cwd: dir, sessionManager: session } as unknown as ExtensionToolContext;
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const textOf = (result: { content: Array<{ type: string }> }): string =>
	result.content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("");

/** Run a read and, like the agent loop, store its result in the session under the call id. */
// Read output is numbered (`N\t`, Claude Code audit finding 16); a trailing newline shows as an empty last line.
async function readAndStore(
	tool: ReturnType<typeof createReadToolDefinition>,
	toolCallId: string,
	params: { path: string; offset?: number; limit?: number } = { path: "a.txt" },
): Promise<{ text: string; entryId: string }> {
	const result = await tool.execute(toolCallId, params, undefined, undefined, ctx);
	const message: ToolResultMessage = {
		role: "toolResult",
		toolCallId,
		toolName: "read",
		content: result.content,
		isError: false,
		timestamp: Date.now(),
	};
	return { text: textOf(result), entryId: session.appendMessage(message) };
}

describe("read dedup", () => {
	it("answers a repeat read of an unchanged range with the stub", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		expect((await readAndStore(read, "call-1")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
		expect((await readAndStore(read, "call-2")).text).toBe(READ_UNCHANGED_STUB);
	});

	it("is off without NYCODE_READ_DEDUP=1", async () => {
		const read = createReadToolDefinition(dir);
		await readAndStore(read, "call-1");
		expect((await readAndStore(read, "call-2")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("follows NYCODE_READ_DEDUP=1", async () => {
		vi.stubEnv("NYCODE_READ_DEDUP", "1");
		const read = createReadToolDefinition(dir);
		await readAndStore(read, "call-1");
		expect((await readAndStore(read, "call-2")).text).toBe(READ_UNCHANGED_STUB);
	});

	it("reads again when the earlier result is not in the session", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await read.execute("call-1", { path: "a.txt" }, undefined, undefined, ctx);
		expect((await readAndStore(read, "call-2")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("reads again a different range", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await readAndStore(read, "call-1");
		expect((await readAndStore(read, "call-2", { path: "a.txt", offset: 2 })).text).toBe("2\ttwo\n3\tthree\n4\t");
	});

	it("reads again after the file changed on disk", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await readAndStore(read, "call-1");
		writeFileSync(file, "one\ntwo\nthree\nfour\n");
		expect((await readAndStore(read, "call-2")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\tfour\n5\t");
	});

	it("reads again after a same-size change that moved the mtime", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await readAndStore(read, "call-1");
		writeFileSync(file, "ONE\ntwo\nthree\n");
		utimesSync(file, new Date(), new Date(Date.now() + 5000));
		expect((await readAndStore(read, "call-2")).text).toBe("1\tONE\n2\ttwo\n3\tthree\n4\t");
	});

	it("reads again after compaction summarized the earlier result", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await readAndStore(read, "call-1");
		const keptId = session.appendMessage({ role: "user", content: "next", timestamp: Date.now() });
		session.appendCompaction("summary", keptId, 1000);
		expect((await readAndStore(read, "call-2")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("still answers with the stub when compaction kept the earlier result", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		const { entryId } = await readAndStore(read, "call-1");
		session.appendCompaction("summary", entryId, 1000);
		expect((await readAndStore(read, "call-2")).text).toBe(READ_UNCHANGED_STUB);
	});

	it("reads again after a context edit cleared the earlier result", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		const { entryId } = await readAndStore(read, "call-1");
		session.appendContextEdit(entryId, { content: "[Old tool result cleared]" });
		expect((await readAndStore(read, "call-2")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("reads again on a branch without the earlier result", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		const rootId = session.appendMessage({ role: "user", content: "start", timestamp: Date.now() });
		await readAndStore(read, "call-1");
		session.branch(rootId);
		expect((await readAndStore(read, "call-2")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("reads again after any bash command", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		const bash = createBashToolDefinition(dir, {
			exposeSessionEnvironment: false,
			operations: { exec: async () => ({ exitCode: 0 }) },
		});
		await readAndStore(read, "call-1");
		await bash.execute("call-2", { command: "true" }, undefined, undefined, ctx);
		expect((await readAndStore(read, "call-3")).text).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("forgets the reads of a path the model edited or wrote", () => {
		const stamp = { mtimeMs: 1, size: 2 };
		session.appendMessage({
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "read",
			content: [{ type: "text", text: "x" }],
			isError: false,
			timestamp: Date.now(),
		});
		recordRead(session, file, stamp, { offset: undefined, limit: undefined, toolCallId: "call-1" });
		expect(hasVisibleUnchangedRead(session, file, undefined, undefined, stamp)).toBe(true);
		recordWrite(session, file, undefined);
		expect(hasVisibleUnchangedRead(session, file, undefined, undefined, stamp)).toBe(false);
	});

	it("never answers a nested call with the stub", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await readAndStore(read, "call-1");
		const nested = await read.execute("call-2/1", { path: "a.txt" }, undefined, undefined, ctx);
		expect(textOf(nested)).toBe("1\tone\n2\ttwo\n3\tthree\n4\t");
	});

	it("starts over when the manager switches to another session", async () => {
		const read = createReadToolDefinition(dir, { dedupUnchanged: true });
		await readAndStore(read, "call-1");
		session.newSession();
		await readAndStore(read, "call-1");
		// The record of the old session's call-1 is gone; this one is new.
		expect((await readAndStore(read, "call-2")).text).toBe(READ_UNCHANGED_STUB);
	});
});

describe("read before edit", () => {
	beforeEach(() => {
		// The read tool records what the model saw while this flag is on.
		vi.stubEnv("NYCODE_READ_BEFORE_EDIT", "1");
	});

	const replaceTwo = { path: "a.txt", edits: [{ oldText: "two", newText: "TWO" }] };

	it("refuses to edit a file not read in this session", async () => {
		const edit = createEditToolDefinition(dir);
		await expect(edit.execute("call-1", replaceTwo, undefined, undefined, ctx)).rejects.toThrow(
			"has not been read in this session",
		);
	});

	it("edits a file after a read, and again after its own edit", async () => {
		const read = createReadToolDefinition(dir);
		const edit = createEditToolDefinition(dir);
		await readAndStore(read, "call-1");
		await edit.execute("call-2", replaceTwo, undefined, undefined, ctx);
		await edit.execute(
			"call-3",
			{ path: "a.txt", edits: [{ oldText: "three", newText: "THREE" }] },
			undefined,
			undefined,
			ctx,
		);
		expect((await readAndStore(read, "call-4")).text).toBe("1\tone\n2\tTWO\n3\tTHREE\n4\t");
	});

	it("refuses to edit a file that changed on disk since the read", async () => {
		const read = createReadToolDefinition(dir);
		const edit = createEditToolDefinition(dir);
		await readAndStore(read, "call-1");
		writeFileSync(file, "one\ntwo\nthree\nfour\n");
		await expect(edit.execute("call-2", replaceTwo, undefined, undefined, ctx)).rejects.toThrow(
			"changed on disk since it was last read",
		);
	});

	it("lets an option turn the check off", async () => {
		const edit = createEditToolDefinition(dir, { requireReadBeforeEdit: false });
		await edit.execute("call-1", replaceTwo, undefined, undefined, ctx);
	});

	it("writes a new file without a read but refuses to overwrite an unread one", async () => {
		const write = createWriteToolDefinition(dir);
		await write.execute("call-1", { path: "new.txt", content: "new" }, undefined, undefined, ctx);
		await write.execute("call-2", { path: "new.txt", content: "newer" }, undefined, undefined, ctx);
		await expect(
			write.execute("call-3", { path: "a.txt", content: "replaced" }, undefined, undefined, ctx),
		).rejects.toThrow("has not been read in this session");
	});

	it("overwrites a file after a read", async () => {
		const read = createReadToolDefinition(dir);
		const write = createWriteToolDefinition(dir);
		await readAndStore(read, "call-1");
		await write.execute("call-2", { path: "a.txt", content: "replaced" }, undefined, undefined, ctx);
		expect((await readAndStore(read, "call-3")).text).toBe("1\treplaced");
	});

	it("is off without NYCODE_READ_BEFORE_EDIT=1", async () => {
		vi.unstubAllEnvs();
		const edit = createEditToolDefinition(dir);
		const write = createWriteToolDefinition(dir);
		await edit.execute("call-1", replaceTwo, undefined, undefined, ctx);
		await write.execute("call-2", { path: "a.txt", content: "replaced" }, undefined, undefined, ctx);
	});
});
