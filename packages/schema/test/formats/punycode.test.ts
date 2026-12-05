// Punycode (RFC 3492) as the hostname formats use it: Decode is the inverse of Encode for every string.

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Decode, Encode } from "../../src/formats/hostname/punycode.ts";

describe("punycode", () => {
	it("decodes what it encodes", () => {
		fc.assert(
			fc.property(fc.string({ unit: "binary", maxLength: 20 }), (text) => {
				expect(Decode(Encode(text))).toBe(text);
			}),
		);
	});

	it("encodes the RFC 3492 sample", () => {
		// RFC 3492 section 7.1, sample (A): Arabic (Egyptian).
		const arabic =
			"\u0644\u064A\u0647\u0645\u0627\u0628\u062A\u0643\u0644\u0645\u0648\u0634\u0639\u0631\u0628\u064A\u061F";
		expect(Encode(arabic)).toBe("egbpdaj6bu4bxfgehfvwxn");
		expect(Decode("egbpdaj6bu4bxfgehfvwxn")).toBe(arabic);
	});
});
