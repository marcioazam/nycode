// Tests of frames for the terminal (slice 11 §4; fix round 1, Fable L9): a write over the launcher's 64 KiB arrives
// as frames each under it, cut only between escape sequences and surrogate pairs, the filter keeping every one whole.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { filterOutput, MAX_FRAME } from "../../../src/node/tui/filter.ts";
import { FRAME_UNITS, splitFrames } from "../../../src/tui/launcher-link/frames.ts";

describe("splitting frames", () => {
	it("keeps a small write whole", () => {
		expect(splitFrames("hello")).toEqual(["hello"]);
	});

	it("cuts a large true-colour paint between sequences, each frame under 64 KiB and passing the filter whole", () => {
		let paint = "";
		for (let cell = 0; cell < 20_000; cell++)
			paint += `\x1b[38;2;${cell % 256};12;200m${cell % 7 === 0 ? "😀" : "é"}`;
		const frames = splitFrames(paint);
		expect(frames.length).toBeGreaterThan(1);
		expect(frames.join("")).toBe(paint);
		for (const frame of frames) {
			expect(frame.length).toBeLessThanOrEqual(FRAME_UNITS);
			expect(Buffer.byteLength(frame)).toBeLessThanOrEqual(MAX_FRAME);
			expect(filterOutput(frame)).toBe(frame);
		}
	});
});

describe("properties", () => {
	it("frames join to the input, within the bound and never cutting a surrogate pair (fast-check)", () => {
		// Text pieces (no ESC, some wide) and short CSI sequences: no sequence nears the bound, so none ends a frame alone.
		const piece = fc.oneof(
			fc.string({ unit: fc.constantFrom(..."abc é😀x"), maxLength: 2000 }),
			fc
				.tuple(
					fc.string({ unit: fc.constantFrom(..."0123456789;?"), maxLength: 10 }),
					fc.constantFrom(..."mHJKABCDsuhl"),
				)
				.map(([params, final]) => `\x1b[${params}${final}`),
		);
		fc.assert(
			fc.property(fc.array(piece, { maxLength: 200 }), (pieces) => {
				const input = pieces.join("");
				const frames = splitFrames(input);
				expect(frames.join("")).toBe(input);
				for (const frame of frames) {
					expect(frame.length).toBeLessThanOrEqual(FRAME_UNITS);
					if (frame.length === 0) continue;
					const first = frame.charCodeAt(0);
					const last = frame.charCodeAt(frame.length - 1);
					expect(first < 0xdc00 || first > 0xdfff).toBe(true);
					expect(last < 0xd800 || last > 0xdbff).toBe(true);
				}
			}),
		);
	});
});
