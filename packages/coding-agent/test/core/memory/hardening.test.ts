import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanMemoryContent } from "../../../src/core/memory/content-scanner.ts";
import { MemoryIndex, redactPrivate, splitSections } from "../../../src/core/memory/fts-index.ts";
import { parseStanding, removeStanding, STANDING_FILE } from "../../../src/core/memory/standing.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-mem-hard-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("Memory hardening (U01-RA-016..017)", () => {
	it("U01-RA-016: MemoryIndex refuses symlinked .index.sqlite, skips symlink notes, and returns [] for limit<=0", () => {
		const outsideDb = join(root, "outside.sqlite");
		writeFileSync(outsideDb, "", "utf8");
		const memDir = mkdtempSync(join(root, "notes-"));
		symlinkSync(outsideDb, join(memDir, ".index.sqlite"));

		const idx = new MemoryIndex(memDir);
		try {
			expect(() => idx.sync()).toThrow(/symlink/i);
		} finally {
			idx.close();
		}

		// Clean directory: symlink .md note must be ignored and limit <= 0 must return []
		const cleanDir = mkdtempSync(join(root, "clean-"));
		const secretNote = join(root, "secret.md");
		writeFileSync(secretNote, "# Secret\nconfidential_token_xyz\n", "utf8");
		symlinkSync(secretNote, join(cleanDir, "linked.md"));
		writeFileSync(join(cleanDir, "real.md"), "# Real\nsearchable_keyword_abc\n", "utf8");

		const cleanIdx = new MemoryIndex(cleanDir);
		try {
			expect(cleanIdx.search("confidential_token_xyz")).toEqual([]);
			expect(cleanIdx.search("searchable_keyword_abc", 0)).toEqual([]);
			expect(cleanIdx.search("searchable_keyword_abc", -5)).toEqual([]);
			expect(cleanIdx.search("searchable_keyword_abc", 5)).toHaveLength(1);
		} finally {
			cleanIdx.close();
		}
	});

	it("U01-RA-017: parseStanding numbers non-empty items sequentially so removeStanding can unpin after blank bullets", () => {
		const raw = "# Standing instructions\n\n- \n-   \n- Always run checks\n- Keep diffs small\n";
		const parsed = parseStanding(raw);
		expect(parsed).toEqual([
			{ index: 1, text: "Always run checks" },
			{ index: 2, text: "Keep diffs small" },
		]);

		const dir = mkdtempSync(join(root, "standing-"));
		writeFileSync(join(dir, STANDING_FILE), raw, "utf8");
		const removed = removeStanding(dir, "1");
		expect(removed.kind).toBe("ok");
		if (removed.kind === "ok") {
			expect(removed.entries).toEqual([{ index: 1, text: "Keep diffs small" }]);
		}
	});

	it("property: parseStanding, splitSections, redactPrivate, and scanMemoryContent maintain invariants", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 300 }), (text) => {
				const entries = parseStanding(text);
				for (const [i, entry] of entries.entries()) {
					expect(entry.index).toBe(i + 1);
					expect(entry.text.length).toBeGreaterThan(0);
				}

				const sections = splitSections(text);
				for (const sec of sections) {
					expect(sec.text.length).toBeGreaterThan(0);
				}

				const redacted = redactPrivate(`<private>${text.replaceAll("</private>", "")}</private>`);
				expect(redacted).toBe("[private]");

				expect(() => scanMemoryContent(text)).not.toThrow();
			}),
			{ numRuns: 80 },
		);
	});
});
