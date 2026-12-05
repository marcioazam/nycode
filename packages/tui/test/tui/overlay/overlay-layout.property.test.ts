// Property tests of `resolveOverlayLayout`: overlay options come from extensions, so any size, margin and
// position combination must give a rectangle inside the terminal.

import assert from "node:assert";
import { describe, it } from "node:test";
import fc from "fast-check";
import { resolveOverlayLayout } from "../../../src/tui/overlay/overlay-layout.ts";
import type { OverlayAnchor, OverlayOptions, SizeValue } from "../../../src/tui/overlay/overlay-types.ts";

const ANCHORS: OverlayAnchor[] = [
	"center",
	"top-left",
	"top-right",
	"bottom-left",
	"bottom-right",
	"top-center",
	"bottom-center",
	"left-center",
	"right-center",
];

// A whole percentage or one with a single decimal digit ("12%", "12.5%"). The number is built first because the
// type `${number}%` is only inferred for a template with one numeric part.
const percent = fc
	.tuple(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 0, max: 9 }))
	.map(([whole, tenth]): `${number}%` => `${(whole * 10 + tenth) / 10}%`);
const size: fc.Arbitrary<SizeValue> = fc.oneof(fc.integer({ min: -50, max: 300 }), percent);

const scenario = fc
	.record({
		termWidth: fc.integer({ min: 1, max: 300 }),
		termHeight: fc.integer({ min: 1, max: 200 }),
		margin: fc.record({
			top: fc.integer({ min: 0, max: 10 }),
			right: fc.integer({ min: 0, max: 10 }),
			bottom: fc.integer({ min: 0, max: 10 }),
			left: fc.integer({ min: 0, max: 10 }),
		}),
		overlayHeight: fc.integer({ min: 0, max: 250 }),
		options: fc.record(
			{
				width: size,
				minWidth: fc.integer({ min: -10, max: 300 }),
				maxHeight: size,
				anchor: fc.constantFrom(...ANCHORS),
				offsetX: fc.integer({ min: -400, max: 400 }),
				offsetY: fc.integer({ min: -400, max: 400 }),
				row: size,
				col: size,
			},
			{ requiredKeys: [] },
		),
	})
	// Margins that leave no room are a separate case: the layout then pins the overlay to the top-left margin.
	.filter(
		({ termWidth, termHeight, margin }) =>
			margin.left + margin.right < termWidth && margin.top + margin.bottom < termHeight,
	);

describe("resolveOverlayLayout properties", () => {
	it("keeps the overlay inside the terminal margins", () => {
		fc.assert(
			fc.property(scenario, ({ termWidth, termHeight, margin, overlayHeight, options }) => {
				const layoutOptions: OverlayOptions = { ...options, margin };
				const { width, row, col, maxHeight } = resolveOverlayLayout(
					layoutOptions,
					overlayHeight,
					termWidth,
					termHeight,
				);
				const availWidth = termWidth - margin.left - margin.right;
				const availHeight = termHeight - margin.top - margin.bottom;
				assert.ok(width >= 1 && width <= availWidth, `width ${width} outside 1..${availWidth}`);
				assert.ok(col >= margin.left && col + width <= termWidth - margin.right, `col ${col} + ${width}`);
				if (maxHeight !== undefined) assert.ok(maxHeight >= 1 && maxHeight <= availHeight);
				const height = maxHeight === undefined ? overlayHeight : Math.min(overlayHeight, maxHeight);
				assert.ok(row >= margin.top, `row ${row} above margin ${margin.top}`);
				if (height <= availHeight) assert.ok(row + height <= termHeight - margin.bottom, `row ${row} + ${height}`);
			}),
		);
	});

	it("sizes a percentage width from the terminal width without rounding drift", () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 300 }), percent, (termWidth, width) => {
				const expected = Math.floor((termWidth * Number.parseFloat(width)) / 100);
				const resolved = resolveOverlayLayout({ width }, 1, termWidth, 10).width;
				assert.strictEqual(resolved, Math.max(1, Math.min(expected, termWidth)));
			}),
		);
	});

	it("falls back to the default width for a string that is not a percentage", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 300 }),
				fc.string().filter((value) => !/^\d+(?:\.\d+)?%$/.test(value)),
				(termWidth, width) => {
					// Extensions are plain JavaScript, so a malformed string can reach the layout at runtime.
					const resolved = resolveOverlayLayout({ width: width as SizeValue }, 1, termWidth, 10).width;
					assert.strictEqual(resolved, Math.min(80, termWidth));
				},
			),
		);
	});
});
