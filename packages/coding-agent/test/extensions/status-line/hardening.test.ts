import { visibleWidth } from "@nycode/tui";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readStatusLineConfig } from "../../../src/extensions/status-line/config.ts";
import { liveRateLimits, normalizeHeaders, parseRateLimits } from "../../../src/extensions/status-line/rate-limits.ts";
import { renderStatusRows, statusRows } from "../../../src/extensions/status-line/rows.ts";

describe("status-line hardening", () => {
	it("clamps and rejects non-finite padding and refreshInterval values", () => {
		const cfg = readStatusLineConfig(
			[],
			{},
			{ command: "echo hi", padding: Number.POSITIVE_INFINITY, refreshInterval: Number.POSITIVE_INFINITY },
		);
		expect(cfg).toEqual({ command: "echo hi", padding: 0, refreshInterval: undefined });

		const clamped = readStatusLineConfig([], {}, { command: "echo hi", padding: 999, refreshInterval: 999_999 });
		expect(clamped).toEqual({ command: "echo hi", padding: 64, refreshInterval: 86_400 });

		const nanCfg = readStatusLineConfig(
			[],
			{},
			{ command: "echo hi", padding: Number.NaN, refreshInterval: Number.NaN },
		);
		expect(nanCfg).toEqual({ command: "echo hi", padding: 0, refreshInterval: undefined });
	});

	it("statusRows handles negative, NaN, and Infinity padding without throwing", () => {
		for (const pad of [-10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			expect(statusRows("one\n", pad)).toEqual({ footer: "one", rows: [] });
			expect(statusRows("one\ntwo\n", pad)).toEqual({ footer: undefined, rows: ["one", "two"] });
		}
	});

	it("normalizeHeaders ignores prototype keys", () => {
		const raw = JSON.parse('{"__proto__":"bad","constructor":"bad","Retry-After":"5"}') as Record<
			string,
			string | null
		>;
		const normalized = normalizeHeaders(raw);
		expect(normalized["retry-after"]).toBe("5");
		expect(Object.hasOwn(normalized, "__proto__")).toBe(false);
		expect(Object.hasOwn(normalized, "constructor")).toBe(false);
	});

	it("property: parseRateLimits and liveRateLimits always clamp percentages to [0, 100]", () => {
		fc.assert(
			fc.property(
				fc.dictionary(fc.string({ maxLength: 40 }), fc.oneof(fc.string({ maxLength: 40 }), fc.constant(null))),
				(rawHeaders) => {
					const normalized = normalizeHeaders(rawHeaders);
					const snapshot = parseRateLimits(normalized);
					if (snapshot) {
						for (const win of [snapshot.five_hour, snapshot.seven_day]) {
							if (!win) continue;
							expect(Number.isFinite(win.used_percentage)).toBe(true);
							expect(win.used_percentage).toBeGreaterThanOrEqual(0);
							expect(win.used_percentage).toBeLessThanOrEqual(100);
							if (win.resets_at !== undefined) expect(Number.isFinite(win.resets_at)).toBe(true);
						}
						const live = liveRateLimits(snapshot);
						if (live) {
							for (const win of [live.five_hour, live.seven_day]) {
								if (!win) continue;
								expect(win.used_percentage).toBeGreaterThanOrEqual(0);
								expect(win.used_percentage).toBeLessThanOrEqual(100);
							}
						}
					}
				},
			),
			{ numRuns: 100 },
		);
	});

	it("property: statusRows splits mutually exclusively and renderStatusRows respects width", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 200 }),
				fc.integer({ min: -5, max: 100 }),
				fc.integer({ min: 1, max: 120 }),
				(stdout, padding, width) => {
					const parsed = statusRows(stdout, padding);
					expect(parsed.footer !== undefined && parsed.rows.length > 0).toBe(false);
					const rendered = renderStatusRows(parsed.rows, width, ["plan 1/2"]);
					for (const line of rendered) {
						expect(visibleWidth(line)).toBeLessThanOrEqual(width);
					}
				},
			),
			{ numRuns: 100 },
		);
	});
});
