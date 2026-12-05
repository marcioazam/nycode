import { describe, expect, it } from "vitest";
import {
	PRUNE_HEAD_CHARS,
	PRUNE_TAIL_CHARS,
	pruneText,
} from "../../../../src/core/compaction/pruning/head-tail-prune.ts";

describe("pruneText", () => {
	it("returns text unchanged when its length is within head + tail budget", () => {
		expect(pruneText("short text")).toBe("short text");
		const exact = "x".repeat(PRUNE_HEAD_CHARS + PRUNE_TAIL_CHARS);
		expect(pruneText(exact)).toBe(exact);
	});

	it("preserves valid UTF-16 surrogate pairs at both head and tail boundaries", () => {
		const text = `${"a".repeat(PRUNE_HEAD_CHARS - 1)}😀${"b".repeat(5000)}😀${"c".repeat(PRUNE_TAIL_CHARS - 1)}`;
		const pruned = pruneText(text);
		expect(pruned.isWellFormed()).toBe(true);
		const expectedCut = text.length - (PRUNE_HEAD_CHARS - 1) - (PRUNE_TAIL_CHARS - 1);
		expect(pruned).toContain(
			`[... ${expectedCut} characters of this old tool result were pruned to save context ...]`,
		);
	});
});
