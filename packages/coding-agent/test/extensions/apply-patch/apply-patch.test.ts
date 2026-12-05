// OpenCode audit finding 17: the apply_patch tool on real files in a temp directory, through the real permission gate.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../../../src/core/extensions/types.ts";
import { setBypassState } from "../../../src/core/permissions/bypass-state.ts";
import { recordRead } from "../../../src/core/tools/read/file-read-state.ts";
import { commitChanges } from "../../../src/extensions/apply-patch/apply.ts";
import { createApplyPatchTool } from "../../../src/extensions/apply-patch/tool.ts";

let dir: string;
let agentDir: string;

beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "apply-patch-")));
	agentDir = mkdtempSync(join(tmpdir(), "apply-patch-agent-"));
	vi.stubEnv("NYCODE_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("NYCODE_BYPASS_PERMISSIONS", "0");
	setBypassState(false);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true });
	rmSync(agentDir, { recursive: true });
});

const file = (name: string) => join(dir, name);
const put = (name: string, text: string) => {
	mkdirSync(join(file(name), ".."), { recursive: true });
	writeFileSync(file(name), text);
};
const wrap = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;

function session() {
	return { getSessionId: () => "s1", buildContextEntries: () => [] };
}

async function run(patchText: string, sessionManager = session()): Promise<string> {
	const ctx = { cwd: dir, hasUI: false, ui: {}, sessionManager } as unknown as ExtensionContext;
	const result = await createApplyPatchTool().execute("call", { patchText }, undefined, undefined, ctx as never);
	return (result.content[0] as { text: string }).text;
}

describe("apply_patch", () => {
	it("adds, updates, moves and deletes several files in one call", async () => {
		put("src/a.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\n");
		put("old.txt", "keep me\nrename me\n");
		put("gone.txt", "bye\n");
		const text = await run(
			wrap(
				[
					"*** Add File: new/dir/n.txt",
					"+hello",
					"+world",
					"*** Update File: src/a.ts",
					"@@",
					" const a = 1;",
					"-const b = 2;",
					"+const b = 20;",
					" const c = 3;",
					"*** Update File: old.txt",
					"*** Move to: moved.txt",
					" keep me",
					"-rename me",
					"+renamed",
					"*** Delete File: gone.txt",
				].join("\n"),
			),
		);
		expect(readFileSync(file("new/dir/n.txt"), "utf8")).toBe("hello\nworld\n");
		expect(readFileSync(file("src/a.ts"), "utf8")).toBe("const a = 1;\nconst b = 20;\nconst c = 3;\n");
		expect(readFileSync(file("moved.txt"), "utf8")).toBe("keep me\nrenamed\n");
		expect(existsSync(file("old.txt"))).toBe(false);
		expect(existsSync(file("gone.txt"))).toBe(false);
		expect(text).toBe("Applied patch:\nA new/dir/n.txt\nM src/a.ts\nR old.txt -> moved.txt\nD gone.txt");
	});

	it("rejects a hunk whose context matches several places and writes nothing", async () => {
		put("a.txt", "x = 1\nfoo\nx = 1\nbar\n");
		put("b.txt", "one\n");
		await expect(
			run(wrap("*** Update File: b.txt\n-one\n+two\n*** Update File: a.txt\n-x = 1\n+x = 2")),
		).rejects.toThrow("matches 2 places (lines 1, 3)");
		expect(readFileSync(file("b.txt"), "utf8")).toBe("one\n");
		expect(readFileSync(file("a.txt"), "utf8")).toBe("x = 1\nfoo\nx = 1\nbar\n");
	});

	it("uses an @@ anchor to pick one of several matches", async () => {
		put("a.txt", "[a]\nx = 1\n[b]\nx = 1\n");
		await run(wrap("*** Update File: a.txt\n@@ [b]\n-x = 1\n+x = 2"));
		expect(readFileSync(file("a.txt"), "utf8")).toBe("[a]\nx = 1\n[b]\nx = 2\n");
	});

	it("rejects missing context, a missing anchor and a missing file", async () => {
		put("a.txt", "one\ntwo\n");
		await expect(run(wrap("*** Update File: a.txt\n-nope\n+x"))).rejects.toThrow("context was not found");
		await expect(run(wrap("*** Update File: a.txt\n@@ nowhere\n-one\n+x"))).rejects.toThrow(
			'"@@ nowhere" line was not found',
		);
		await expect(run(wrap("*** Update File: zzz.txt\n-one\n+x"))).rejects.toThrow("zzz.txt: the file does not exist");
		await expect(run(wrap("*** Delete File: zzz.txt"))).rejects.toThrow("the file does not exist");
	});

	it("refuses to add an existing file, move onto one, or touch a path twice", async () => {
		put("a.txt", "one\n");
		put("b.txt", "two\n");
		await expect(run(wrap("*** Add File: a.txt\n+x"))).rejects.toThrow("already exists");
		await expect(run(wrap("*** Update File: a.txt\n*** Move to: b.txt\n-one\n+x"))).rejects.toThrow(
			"that file already exists",
		);
		await expect(run(wrap("*** Update File: a.txt\n-one\n+x\n*** Delete File: a.txt"))).rejects.toThrow(
			"more than once",
		);
		expect(readFileSync(file("a.txt"), "utf8")).toBe("one\n");
	});

	it("keeps CRLF line endings, a BOM, and untouched lines", async () => {
		put("w.txt", "\uFEFFa\r\nb\r\nc\r\n");
		await run(wrap("*** Update File: w.txt\n a\n-b\n+B1\n+B2\n c"));
		expect(readFileSync(file("w.txt"), "utf8")).toBe("\uFEFFa\r\nB1\r\nB2\r\nc\r\n");
	});

	it("matches context written with different indentation and keeps the file's own context lines", async () => {
		put("i.ts", "if (x) {\n\tfoo();\n\tbar();\n}\n");
		await run(wrap("*** Update File: i.ts\n foo();\n-bar();\n+\tbaz();"));
		expect(readFileSync(file("i.ts"), "utf8")).toBe("if (x) {\n\tfoo();\n\tbaz();\n}\n");
	});

	it("appends at the end of a file without a final newline, and pins a hunk with End of File", async () => {
		put("e.txt", "a\nb\na\nb");
		await run(wrap("*** Update File: e.txt\n a\n-b\n+B\n*** End of File"));
		expect(readFileSync(file("e.txt"), "utf8")).toBe("a\nb\na\nB");
		await run(wrap("*** Update File: e.txt\n@@\n+tail"));
		expect(readFileSync(file("e.txt"), "utf8")).toBe("a\nb\na\nB\ntail\n");
	});

	it("inserts after an anchor when the hunk only adds lines", async () => {
		put("n.txt", "a\nb\nc\n");
		await run(wrap("*** Update File: n.txt\n@@ b\n+b2"));
		expect(readFileSync(file("n.txt"), "utf8")).toBe("a\nb\nb2\nc\n");
	});

	it("deletes lines and applies hunks in file order", async () => {
		put("d.txt", "1\n2\n3\n4\n5\n");
		await run(wrap("*** Update File: d.txt\n-2\n@@\n-4\n 5"));
		expect(readFileSync(file("d.txt"), "utf8")).toBe("1\n3\n5\n");
		await expect(run(wrap("*** Update File: d.txt\n-5\n@@\n-1"))).rejects.toThrow("after the previous hunk");
	});

	it("adds an empty file and rejects binary files", async () => {
		put("bin.dat", "a\u0000b");
		await run(wrap("*** Add File: empty.txt"));
		expect(readFileSync(file("empty.txt"), "utf8")).toBe("");
		await expect(run(wrap("*** Update File: bin.dat\n-a\n+b"))).rejects.toThrow("binary file");
	});

	it("rejects paths outside the working directory, symlink escapes included", async () => {
		await expect(run(wrap("*** Add File: ../escape.txt\n+x"))).rejects.toThrow("outside the working directory");
		await expect(run(wrap("*** Add File: /etc/apply-patch-test\n+x"))).rejects.toThrow(
			"outside the working directory",
		);
		const outside = mkdtempSync(join(tmpdir(), "apply-patch-out-"));
		try {
			symlinkSync(outside, file("link"));
			await expect(run(wrap("*** Add File: link/x.txt\n+x"))).rejects.toThrow("outside the working directory");
			expect(existsSync(join(outside, "x.txt"))).toBe(false);
		} finally {
			rmSync(outside, { recursive: true });
		}
	});

	it("rejects a malformed patch before touching any file", async () => {
		put("a.txt", "one\n");
		await expect(run("*** Update File: a.txt\n-one\n+two")).rejects.toThrow("*** Begin Patch");
		expect(readFileSync(file("a.txt"), "utf8")).toBe("one\n");
	});

	it("goes through the permission gate for every file: a denied file stops the whole patch", async () => {
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ permissions: { deny: ["Edit(**/secret.txt)"] } }),
		);
		put("secret.txt", "s\n");
		await expect(run(wrap("*** Add File: fine.txt\n+x\n*** Update File: secret.txt\n-s\n+t"))).rejects.toThrow(
			/refused by the permission gate for .*secret\.txt/,
		);
		expect(existsSync(file("fine.txt"))).toBe(false);
		expect(readFileSync(file("secret.txt"), "utf8")).toBe("s\n");
	});

	it("follows read-before-edit when NYCODE_READ_BEFORE_EDIT=1", async () => {
		vi.stubEnv("NYCODE_READ_BEFORE_EDIT", "1");
		put("r.txt", "one\n");
		const manager = session();
		await expect(run(wrap("*** Update File: r.txt\n-one\n+two"), manager)).rejects.toThrow("has not been read");
		const { mtimeMs, size } = statSync(file("r.txt"));
		recordRead(manager as never, file("r.txt"), { mtimeMs, size }, undefined);
		await run(wrap("*** Update File: r.txt\n-one\n+two"), manager);
		// The patch's own write counts as seen: a second patch needs no new read.
		await run(wrap("*** Update File: r.txt\n-two\n+three"), manager);
		expect(readFileSync(file("r.txt"), "utf8")).toBe("three\n");
	});

	it("puts the files already written back when a later write fails", async () => {
		put("a.txt", "before\n");
		put("blocker", "i am a file\n");
		await expect(
			commitChanges([
				{
					kind: "write",
					abs: file("a.txt"),
					display: "a.txt",
					content: "after\n",
					before: Buffer.from("before\n"),
				},
				{ kind: "write", abs: file("new.txt"), display: "new.txt", content: "n\n", before: undefined },
				{ kind: "write", abs: file("blocker/x.txt"), display: "blocker/x.txt", content: "x", before: undefined },
			]),
		).rejects.toThrow();
		expect(readFileSync(file("a.txt"), "utf8")).toBe("before\n");
		expect(existsSync(file("new.txt"))).toBe(false);
	});
});
