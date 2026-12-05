import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseFrontmatter } from "../../../src/extensions/claude-rules/index.ts";
import { agentOmitsClaudeMd } from "../../../src/extensions/claude-rules/omit-claude-md.ts";

describe("claude-rules hardening", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-ext27-claude-rules-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("skips directories named *.md without throwing in agentOmitsClaudeMd", () => {
		mkdirSync(join(dir, "00-broken.md"));
		writeFileSync(join(dir, "z-worker.md"), "---\nname: worker\nomitClaudeMd: true\n---\nbody\n", "utf-8");
		expect(agentOmitsClaudeMd("worker", [dir])).toBe(true);
		expect(agentOmitsClaudeMd("missing", [dir])).toBe(false);
	});

	it("property: parseFrontmatter never throws and always returns a body suffix of the input", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 200 }), (content) => {
				const parsed = parseFrontmatter(content);
				expect(Array.isArray(parsed.paths)).toBe(true);
				expect(content.endsWith(parsed.body)).toBe(true);
				if (!content.startsWith("---") && !content.startsWith("\uFEFF---")) {
					expect(parsed.paths).toEqual([]);
					expect(parsed.body).toBe(content);
				}
			}),
		);
	});
});
