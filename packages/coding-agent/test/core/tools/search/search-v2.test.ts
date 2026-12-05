// Achado 18 (B-07), experimental.searchV2: grep refuses match-everything patterns, uses smart case, takes exclude
// globs, groups rows by file with a git mark, pages with a cursor and falls back once for a word with no exact hit;
// find takes exclude globs, pages with a cursor and cuts weak results to samples. Off, both tools are unchanged.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFindTool } from "../../../../src/core/tools/search/find.ts";
import {
	capWeakFindResults,
	checkGrepPattern,
	decodeSearchCursor,
	encodeSearchCursor,
	FIND_WEAK_SAMPLE_SIZE,
	formatGroupedGrep,
	gitModifiedFiles,
	isWeakFindResult,
	queryHash,
} from "../../../../src/core/tools/search/format.ts";
import { createGrepTool } from "../../../../src/core/tools/search/grep.ts";

let repo: string;
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

beforeAll(() => {
	repo = mkdtempSync(join(tmpdir(), "nycode-search-v2-"));
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
	git("init", "-q");
	git("config", "user.email", "t@example.invalid");
	git("config", "user.name", "t");
	mkdirSync(join(repo, "src"));
	mkdirSync(join(repo, "dist"));
	writeFileSync(join(repo, "src", "auth.ts"), "export class AuthHandler {}\nconst authHandler = new AuthHandler();\n");
	writeFileSync(join(repo, "src", "util.ts"), "export const auth_handler_id = 1;\n");
	writeFileSync(join(repo, "dist", "auth.js"), "class AuthHandler {}\n");
	git("add", ".");
	git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init");
	writeFileSync(join(repo, "src", "util.ts"), "export const auth_handler_id = 2;\n");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe("search format helpers", () => {
	it.each([".*", ".+", "*", "^.*$", "\\s*", "\\S*", "[]*", "[^]*", ".", "  "])("refuses the pattern %j", (pattern) => {
		expect(checkGrepPattern(pattern).kind).toBe("rejected_wildcard");
	});

	it.each(["auth", "a.*b", "^export", "\\bfoo\\b"])("accepts the pattern %j", (pattern) => {
		expect(checkGrepPattern(pattern)).toEqual({ kind: "valid" });
	});

	it("evaluates pathological repeated wildcard patterns in linear time", () => {
		const started = performance.now();
		expect(checkGrepPattern(`${".*".repeat(5_000)}!`)).toEqual({ kind: "valid" });
		expect(checkGrepPattern(".*".repeat(5_000)).kind).toBe("rejected_wildcard");
		expect(performance.now() - started).toBeLessThan(200);
	});

	it("binds a cursor to its query and rejects a malformed one", () => {
		const hash = queryHash({ pattern: "x", path: "src", limit: 5, cursor: "c" });
		expect(hash).toBe(queryHash({ path: "src", pattern: "x" }));
		const cursor = encodeSearchCursor({ queryHash: hash, offset: 10, limit: 5 });
		expect(decodeSearchCursor(cursor, hash)).toEqual({
			kind: "valid",
			payload: { v: 1, queryHash: hash, offset: 10, limit: 5 },
		});
		expect(decodeSearchCursor(cursor, "other")).toEqual({ kind: "invalid", reason: "query_mismatch" });
		expect(decodeSearchCursor("%%%", hash)).toEqual({ kind: "invalid", reason: "malformed" });
		const bad = Buffer.from(JSON.stringify({ v: 1, queryHash: hash, offset: -1, limit: 5 })).toString("base64url");
		expect(decodeSearchCursor(bad, hash)).toEqual({ kind: "invalid", reason: "malformed" });
		expect(decodeSearchCursor(Buffer.from("7").toString("base64url"), hash)).toEqual({
			kind: "invalid",
			reason: "malformed",
		});
	});

	it("groups rows by file, marks changed files and cuts weak find results", () => {
		const grouped = formatGroupedGrep(
			[
				{ file: "a.ts", line: 1, text: "x", isMatch: true },
				{ file: "a.ts", line: 2, text: "y", isMatch: false },
				{ file: "b.ts", line: 3, text: "z", isMatch: true },
			],
			(file) => file === "b.ts",
		);
		expect(grouped).toBe("a.ts\n  1: x\n  2- y\n\nb.ts [modified in git]\n  3: z");
		expect(isWeakFindResult("node_modules/x/a.js")).toBe(true);
		expect(isWeakFindResult("a/b/c/d/e/f/g/h/i.ts")).toBe(true);
		expect(isWeakFindResult("src/a.ts")).toBe(false);
		const weak = Array.from({ length: 20 }, (_, i) => `dist/f${i}.js`);
		const capped = capWeakFindResults(["src/a.ts", ...weak]);
		expect(capped.shown).toHaveLength(1 + FIND_WEAK_SAMPLE_SIZE);
		expect(capped.omitted).toBe(20 - FIND_WEAK_SAMPLE_SIZE);
		expect(capWeakFindResults(["src/a.ts", "dist/x.js"]).omitted).toBe(0);
	});

	it("lists files git reports changed, and nothing outside a repository", () => {
		expect([...gitModifiedFiles(repo)]).toEqual([join(repo, "src", "util.ts")]);
		expect(gitModifiedFiles(tmpdir(), Date.now() + 10_000).size).toBe(0);
	});
});

describe("grep with searchV2", () => {
	const grep = () => createGrepTool(repo, { searchV2: true });

	it("refuses a match-everything pattern with a pointer to find", async () => {
		expect(text(await grep().execute("g", { pattern: ".*" }))).toContain("Use find to list files");
	});

	it("uses smart case, groups by file with the git mark and honors exclude", async () => {
		const out = text(await grep().execute("g", { pattern: "authhandler", exclude: ["dist/**"] }));
		expect(out).toContain("src/auth.ts\n  1: export class AuthHandler {}");
		expect(out).not.toContain("dist/");
		const marked = text(await grep().execute("g", { pattern: "auth_handler" }));
		expect(marked).toContain("src/util.ts [modified in git]");
	});

	it("pages through matches with the cursor and rejects one from another query", async () => {
		const first = text(await grep().execute("g", { pattern: "AuthHandler", limit: 1, exclude: ["dist/**"] }));
		const cursor = /cursor="([^"]+)"/.exec(first)?.[1] ?? "";
		expect(cursor).not.toBe("");
		const second = text(
			await grep().execute("g", { pattern: "AuthHandler", limit: 1, exclude: ["dist/**"], cursor }),
		);
		expect(second).toContain("2: const authHandler");
		expect(second).not.toContain("1: export class");
		expect(text(await grep().execute("g", { pattern: "other", cursor }))).toContain(
			"Invalid cursor (query_mismatch)",
		);
	});

	it("falls back once to case-insensitive, separator-tolerant matches when the word has no exact hit", async () => {
		const out = text(await grep().execute("g", { pattern: "authhandlerid" }));
		expect(out.startsWith("[fallback: case-insensitive/fuzzy matches — 0 exact hits]")).toBe(true);
		expect(out).toContain("auth_handler_id");
		expect(text(await grep().execute("g", { pattern: "nothingmatcheshere" }))).toBe("No matches found");
	});

	it("leaves grep unchanged without the flag", async () => {
		const out = text(await createGrepTool(repo).execute("g", { pattern: "authhandler" }));
		expect(out).toBe("No matches found");
	});
});

describe("find with searchV2", () => {
	const find = () => createFindTool(repo, { searchV2: true });

	it("excludes globs and pages with a cursor", async () => {
		expect(text(await find().execute("f", { pattern: "*.ts", exclude: ["util.ts"] }))).toBe("src/auth.ts");
		const first = text(await find().execute("f", { pattern: "*.ts", limit: 1 }));
		const cursor = /cursor="([^"]+)"/.exec(first)?.[1] ?? "";
		const second = text(await find().execute("f", { pattern: "*.ts", limit: 1, cursor }));
		expect([first.split("\n")[0], second.split("\n")[0]].sort()).toEqual(["src/auth.ts", "src/util.ts"]);
		expect(text(await find().execute("f", { pattern: "*.md", cursor }))).toContain("Invalid cursor");
	});

	it("cuts weak results through custom operations too", async () => {
		const weak = Array.from({ length: 12 }, (_, i) => `node_modules/p/f${i}.js`);
		const tool = createFindTool(repo, {
			searchV2: true,
			operations: { exists: () => true, glob: () => ["src/a.js", ...weak] },
		});
		const out = text(await tool.execute("f", { pattern: "*.js" }));
		expect(out.split("\n").filter((l) => l.endsWith(".js"))).toHaveLength(1 + FIND_WEAK_SAMPLE_SIZE);
		expect(out).toContain("7 more results in generated, vendored or deep paths left out");
	});
});
