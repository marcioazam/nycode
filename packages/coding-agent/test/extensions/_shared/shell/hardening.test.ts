import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { expandDynamicContent } from "../../../../src/extensions/_shared/shell/command-spans.ts";
import { shellWords, splitSegments } from "../../../../src/extensions/_shared/shell/shell-split.ts";
import { stripBlockComments } from "../../../../src/extensions/_shared/shell/strip-comments.ts";

const tempDirs: string[] = [];

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "nycode-shell-hardening-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("expandDynamicContent @reference size bound", () => {
	it("leaves oversized @file references literal instead of reading unbounded files into memory", async () => {
		const dir = mkTmp();
		writeFileSync(join(dir, "huge.txt"), Buffer.alloc(2 * 1024 * 1024 + 64, "a"));
		const out = await expandDynamicContent("See @huge.txt here", dir, async () => ({
			stdout: "",
			stderr: "",
			code: 0,
			killed: false,
		}));
		expect(out).toBe("See @huge.txt here");
	});
});

describe("shell-split and strip-comments property tests", () => {
	it("shellWords and splitSegments never throw on arbitrary strings", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 120 }), (input) => {
				const segments = splitSegments(input);
				expect(Array.isArray(segments)).toBe(true);
				for (const seg of segments) {
					const words = shellWords(seg);
					expect(Array.isArray(words)).toBe(true);
				}
			}),
			{ numRuns: 80 },
		);
	});

	it("stripBlockComments never increases length on arbitrary mixed comment/fence strings", () => {
		const textArb = fc
			.array(
				fc.oneof(
					fc.constant("<!--"),
					fc.constant("-->"),
					fc.constant("```"),
					fc.constant("\n"),
					fc.constant("hello "),
					fc.string({ maxLength: 12 }),
				),
				{ maxLength: 12 },
			)
			.map((parts) => parts.join(""));

		fc.assert(
			fc.property(textArb, (input) => {
				const once = stripBlockComments(input);
				expect(typeof once).toBe("string");
				expect(once.length).toBeLessThanOrEqual(input.length);
			}),
			{ numRuns: 60 },
		);
	});
});
