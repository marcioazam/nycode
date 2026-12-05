import { describe, expect, it } from "vitest";
import { capIndexForPrompt, INDEX_MAX_BYTES } from "../../../src/extensions/memory/index.ts";

describe("capIndexForPrompt", () => {
	it("caps a single ASCII line exceeding INDEX_MAX_BYTES within the byte budget", () => {
		const oversized = "a".repeat(INDEX_MAX_BYTES + 1);
		const capped = capIndexForPrompt(oversized);
		expect(Buffer.byteLength(capped, "utf-8")).toBeLessThanOrEqual(INDEX_MAX_BYTES);
		expect(capped).toContain('action "list"');
		expect(capped.startsWith("a".repeat(100))).toBe(true);
	});

	it("caps an oversized first line followed by a normal entry and reports dropped entries", () => {
		const index = `${"b".repeat(INDEX_MAX_BYTES + 500)}\n- [second](second.md): normal entry\n`;
		const capped = capIndexForPrompt(index);
		expect(Buffer.byteLength(capped, "utf-8")).toBeLessThanOrEqual(INDEX_MAX_BYTES);
		expect(capped).toContain("1 more memories not shown");
		expect(capped).not.toContain("normal entry");
	});

	it("cuts multibyte UTF-8 characters cleanly without replacement characters", () => {
		// 4-byte emoji (🚀) and 3-byte CJK (中) straddling the cut boundary.
		for (const ch of ["🚀", "中", "é"]) {
			const oversized = ch.repeat(Math.ceil((INDEX_MAX_BYTES + 200) / Buffer.byteLength(ch, "utf-8")));
			const capped = capIndexForPrompt(oversized);
			expect(Buffer.byteLength(capped, "utf-8")).toBeLessThanOrEqual(INDEX_MAX_BYTES);
			expect(capped).not.toContain("\uFFFD");
			// Round-tripping UTF-8 preserves exact text (valid UTF-8, no lone surrogates).
			expect(Buffer.from(capped, "utf-8").toString("utf-8")).toBe(capped);
		}
	});
});
