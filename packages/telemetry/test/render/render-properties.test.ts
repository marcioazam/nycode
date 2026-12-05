import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StoredSpan } from "../../src/index.ts";
import { parseOtelHeaders, parseOtelResourceAttributes, renderTrace, toOtlpTraces } from "../../src/render.ts";

/** Any UTF-16 text: controls, DEL, C1 and lone surrogates included. */
const anyText = fc
	.array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 40 })
	.map((units) => String.fromCharCode(...units));

/** Raw control characters other than the newline that separates the lines of a rendering. */
const RAW_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

describe("renderTrace properties", () => {
	it("renders every span once, on its own line, with no raw control character, whatever the parents", () => {
		const spans = fc.integer({ min: 1, max: 8 }).chain((count) =>
			fc.array(fc.record({ parent: fc.option(fc.integer({ min: 0, max: count + 1 })), text: anyText }), {
				minLength: count,
				maxLength: count,
			}),
		);
		fc.assert(
			fc.property(spans, (generated) => {
				const stored: StoredSpan[] = generated.map(({ parent, text }, index) => ({
					id: `s${index}`,
					traceId: "t",
					// A parent past the last span is absent; one that names a later or the same span makes a cycle.
					...(parent === null ? {} : { parentId: `s${parent}` }),
					name: `n${index}`,
					startedMs: index,
					endedMs: index + 1,
					attributes: { text, [text]: text },
					events: [],
					links: [],
					status: { status: "ok" },
				}));
				const lines = renderTrace(stored).split("\n");
				expect(lines).toHaveLength(stored.length);
				expect(lines.join("\n")).not.toMatch(RAW_CONTROL);
				for (const [index, line] of lines.entries()) {
					expect(line.trimStart().startsWith("n"), String(index)).toBe(true);
				}
				expect(new Set(lines.map((line) => line.trimStart().split(" ")[0])).size).toBe(stored.length);
			}),
		);
	});
});

describe("OTel environment parser properties", () => {
	it("never throws, never changes the prototype and never keeps an empty key", () => {
		fc.assert(
			fc.property(anyText, (raw) => {
				for (const parse of [parseOtelResourceAttributes, parseOtelHeaders]) {
					const parsed = parse(raw);
					expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
					expect(Object.keys(parsed)).not.toContain("");
					expect(Object.keys(parsed)).not.toContain("__proto__");
				}
			}),
		);
	});

	it("round-trips plain pairs, the last of a repeated key winning", () => {
		const key = fc.stringMatching(/^[a-z][a-z0-9._-]{0,10}$/);
		const value = fc.stringMatching(/^[A-Za-z0-9._-]{0,10}$/);
		fc.assert(
			fc.property(fc.array(fc.tuple(key, value), { maxLength: 8 }), (pairs) => {
				const raw = pairs.map(([k, v]) => `${k}=${v}`).join(",");
				expect(parseOtelResourceAttributes(raw)).toEqual(Object.fromEntries(pairs));
				expect(parseOtelHeaders(raw)).toEqual(Object.fromEntries(pairs));
			}),
		);
	});
});

describe("OTLP time properties", () => {
	it("writes any microsecond time as exact integer nanoseconds", () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 4_000_000_000_000_000 }), (microseconds) => {
				const out = toOtlpTraces(
					[
						{
							traceId: "t",
							spanId: "s",
							name: "n",
							startTimeMs: microseconds / 1000,
							endTimeMs: microseconds / 1000,
						},
					],
					{},
				) as {
					resourceSpans: [{ scopeSpans: [{ spans: [{ startTimeUnixNano: string; endTimeUnixNano: string }] }] }];
				};
				const [span] = out.resourceSpans[0].scopeSpans[0].spans;
				const expected = (BigInt(microseconds) * 1000n).toString();
				expect(span.startTimeUnixNano).toBe(expected);
				expect(span.endTimeUnixNano).toBe(expected);
			}),
		);
	});
});
