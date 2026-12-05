import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDurationMs } from "../../src/cli/governance-commands.ts";
import { decodeStdinBytes } from "../../src/cli/initial-message.ts";

describe("properties", () => {
	it("decodeStdinBytes never throws, whatever the bytes or the BOM", () => {
		const boms = [[], [0xef, 0xbb, 0xbf], [0xff, 0xfe], [0xfe, 0xff]];
		fc.assert(
			fc.property(fc.constantFrom(...boms), fc.uint8Array({ maxLength: 64 }), (bom, bytes) => {
				expect(typeof decodeStdinBytes(Buffer.concat([Buffer.from(bom), bytes]))).toBe("string");
			}),
		);
	});

	it("parseDurationMs is the amount times the unit for every <N>d, <N>h and <N>m", () => {
		const unitMs = { d: 86_400_000, h: 3_600_000, m: 60_000 };
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 100_000 }), fc.constantFrom("d", "h", "m"), (amount, unit) => {
				expect(parseDurationMs(`${amount}${unit}`)).toBe(amount * unitMs[unit]);
			}),
		);
	});
});
