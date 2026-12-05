import { describe, expect, it } from "vitest";
import { decodeBase64UrlUtf8, decodeJwtPayload } from "../../../src/utils/oauth/jwt.ts";

// Both decoders must accept and reject the same segments (commit d54842e06, S03B0-002: malformed padding).
describe.each([
	["Buffer", {}],
	["atob", { preferWebFallback: true }],
] as const)("decodeBase64UrlUtf8 with the %s decoder", (_name, options) => {
	it.each([
		["YQ==", "a"],
		["YQ", "a"],
		["YWI=", "ab"],
		["YWI", "ab"],
		["YWJj", "abc"],
		["Pj4+Pw==", ">>>?"],
		["Pj4-Pw", ">>>?"],
		["w6k=", "é"],
	])("decodes %j", (segment, expected) => {
		expect(decodeBase64UrlUtf8(segment, options)).toBe(expected);
	});

	it.each([
		["", "empty"],
		["=", "only padding"],
		["====", "only padding"],
		["ab=", "padding that does not complete the quantum"],
		["abc==", "too much padding for the last quantum"],
		["a===", "three padding characters"],
		["ab=c", "padding inside the segment"],
		["abcde", "a length that no byte count produces"],
		["ab$d", "a character outside the alphabet"],
		["ab d", "whitespace"],
		["/w==", "bytes that are not UTF-8"],
	])("rejects %j (%s)", (segment) => {
		expect(decodeBase64UrlUtf8(segment, options)).toBeNull();
	});
});

describe("decodeJwtPayload", () => {
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

	it("decodes the payload object of a three-part token", () => {
		expect(decodeJwtPayload(`h.${encode({ sub: "é", n: 1 })}.s`)).toEqual({ sub: "é", n: 1 });
	});

	it("returns null for a wrong part count, an empty payload, a non-object payload and misaligned padding", () => {
		expect(decodeJwtPayload("a.b")).toBeNull();
		expect(decodeJwtPayload("a..c")).toBeNull();
		expect(decodeJwtPayload(`h.${encode([1])}.s`)).toBeNull();
		expect(decodeJwtPayload(`h.${encode("text")}.s`)).toBeNull();
		expect(decodeJwtPayload("h.eyJhIjoxfQ=.s")).toBeNull();
		expect(decodeJwtPayload("h.%%%.s")).toBeNull();
	});
});
