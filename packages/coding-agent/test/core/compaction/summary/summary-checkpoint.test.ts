import { describe, expect, it } from "vitest";
import {
	extractSummaryCheckpoint,
	HISTORY_CHECKPOINT_HEADINGS,
	TURN_PREFIX_CHECKPOINT_HEADINGS,
} from "../../../../src/core/compaction/summary/summary-checkpoint.ts";

const CHECKPOINT = "## Goal\nShip it\n\n## Next Steps\n1. run `echo $' $& $$`";

describe("extractSummaryCheckpoint", () => {
	it("keeps a well-formed checkpoint unchanged", () => {
		expect(extractSummaryCheckpoint(`${CHECKPOINT}\n`, HISTORY_CHECKPOINT_HEADINGS)).toBe(CHECKPOINT);
	});

	it("drops a conversational preamble before the first heading", () => {
		const raw = `Sure, here is the summary you asked for:\n\n${CHECKPOINT}`;
		expect(extractSummaryCheckpoint(raw, HISTORY_CHECKPOINT_HEADINGS)).toBe(CHECKPOINT);
	});

	it("takes the <summary> body and drops <analysis>", () => {
		const raw = `<analysis>thinking about ## Goal here</analysis>\n<summary>\n${CHECKPOINT}\n</summary>\ntrailing`;
		expect(extractSummaryCheckpoint(raw, HISTORY_CHECKPOINT_HEADINGS)).toBe(CHECKPOINT);
	});

	it("runs an unclosed <summary> block to the end", () => {
		expect(extractSummaryCheckpoint(`<summary>${CHECKPOINT}`, HISTORY_CHECKPOINT_HEADINGS)).toBe(CHECKPOINT);
	});

	it("falls back to the heading when the <summary> block is empty", () => {
		expect(extractSummaryCheckpoint(`<summary></summary>\nok\n${CHECKPOINT}`, HISTORY_CHECKPOINT_HEADINGS)).toBe(
			CHECKPOINT,
		);
	});

	it("keeps replacement patterns literally", () => {
		const out = extractSummaryCheckpoint(`Intro\n${CHECKPOINT}`, HISTORY_CHECKPOINT_HEADINGS);
		expect(out).toContain("$' $& $$");
	});

	it("returns the trimmed text when no known heading exists", () => {
		expect(extractSummaryCheckpoint("  free-form summary  ", HISTORY_CHECKPOINT_HEADINGS)).toBe("free-form summary");
	});

	it("does not match a heading in the middle of a line", () => {
		const raw = "Notes mention ## Goal inline\n## Goal\nreal";
		expect(extractSummaryCheckpoint(raw, HISTORY_CHECKPOINT_HEADINGS)).toBe("## Goal\nreal");
	});

	it("uses the turn prefix heading for split turns", () => {
		const raw = "Here you go.\n## Original Request\nfix bug";
		expect(extractSummaryCheckpoint(raw, TURN_PREFIX_CHECKPOINT_HEADINGS)).toBe("## Original Request\nfix bug");
	});
});
