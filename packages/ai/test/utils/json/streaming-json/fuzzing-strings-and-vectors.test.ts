// StreamingJsonParser differential fuzzing, strings, and ported test vectors.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../../../src/types/json.ts";
import { parseStreamingJson } from "../../../../src/utils/json/json-parse.ts";
import { StreamingJsonParser } from "../../../../src/utils/json/streaming-json.ts";
import {
	CHUNK_SIZES,
	expectJson,
	finalSnapshot,
	pick,
	random,
	randomDocuments,
	read32,
	referenceSnapshot,
	stream,
} from "./streaming-json-test-support.ts";

describe("StreamingJsonParser differential fuzzing", () => {
	it("matches the reference after every piece, at every chunk size, with insignificant whitespace", () => {
		for (const text of randomDocuments(1, 250, true)) {
			for (const size of CHUNK_SIZES) {
				for (const { read, snapshot } of stream(text, size === "random" ? random(read32(text)) : size)) {
					expect(snapshot, `${JSON.stringify(read)} (chunk size ${size})`).toEqual(referenceSnapshot(read));
				}
			}
		}
	});

	it("matches today's parseStreamingJson at every prefix of compact documents", () => {
		for (const text of randomDocuments(2, 400, false)) {
			for (const { read, snapshot } of stream(text, 1)) {
				// Documented differences: parseStreamingJson trims trailing whitespace, and shows an unfinished root
				// `null` as {}.
				if (/\s$/.test(read)) continue;
				const expected = parseStreamingJson(read);
				if (snapshot === null && "null".startsWith(read)) continue;
				expect(snapshot ?? {}, JSON.stringify(read)).toEqual(expected);
			}
		}
	});

	it("reads complete documents exactly like JSON.parse", () => {
		for (const text of [...randomDocuments(3, 300, true), ...randomDocuments(4, 300, false)]) {
			const expected = JSON.parse(text) as JsonValue;
			for (const size of CHUNK_SIZES) {
				expect(finalSnapshot(text, size === "random" ? 5 : size), text).toEqual(expected);
			}
		}
	});

	it("never changes a snapshot once it is returned", () => {
		for (const text of randomDocuments(5, 150, true)) {
			for (const { snapshot, copy } of stream(text, random(read32(text)))) expect(snapshot).toEqual(copy);
		}
	});

	it("repairs raw control characters and invalid escapes like parseStreamingJson, and shows them while streaming", () => {
		const rand = random(6);
		const malformed = ["\n", "\t", "\u0000", "\\d", "\\x41", "\\u12", "\\uZZZZ", "\\u00e9", "\\\\", "\\q"];
		for (let round = 0; round < 300; round++) {
			let content = "";
			for (let index = 0; index < 6; index++) content += pick(rand, [...malformed, "a", " ", "é"]);
			const text = `{"path":"p","content":"${content}","n":${round}}`;
			// Complete text: the same repaired value as today's parser.
			expect(finalSnapshot(text, 1), JSON.stringify(text)).toEqual(parseStreamingJson(text));
			for (const { read, snapshot } of stream(text, 1)) {
				expect(snapshot, JSON.stringify(read)).toEqual(referenceSnapshot(read));
			}
		}
	});
});

describe("StreamingJsonParser strings", () => {
	it("holds an escape back until it is complete, at every split position", () => {
		for (const [text, value] of [
			[String.raw`{"a":"x\u00e9y"}`, "xéy"],
			[String.raw`{"a":"x\ny"}`, "x\ny"],
			[String.raw`{"a":"x\\y"}`, "x\\y"],
			[String.raw`{"a":"x\"y"}`, 'x"y'],
			[String.raw`{"a":"x\/y"}`, "x/y"],
		] as const) {
			for (let split = 0; split <= text.length; split++) {
				const parser = new StreamingJsonParser();
				parser.append(text.slice(0, split));
				expect(parser.snapshot(), text.slice(0, split)).toEqual(referenceSnapshot(text.slice(0, split)));
				parser.append(text.slice(split));
				expect(parser.snapshot()).toEqual({ a: value });
			}
		}
	});

	it("joins surrogate pairs split across pieces, escaped or raw", () => {
		const escaped = String.raw`{"a":"\ud83d\ude00!"}`;
		const raw = '{"a":"😀!"}';
		for (const text of [escaped, raw]) {
			for (let split = 0; split <= text.length; split++) {
				const parser = new StreamingJsonParser();
				parser.append(text.slice(0, split));
				parser.snapshot();
				parser.append(text.slice(split));
				expect(parser.snapshot()).toEqual({ a: "😀!" });
			}
		}
		// A high surrogate whose low half has not arrived shows alone, like JSON.parse() of the escape.
		const parser = new StreamingJsonParser();
		parser.append(String.raw`{"a":"\ud83d`);
		expect(parser.snapshot()).toEqual({ a: "\ud83d" });
	});

	it("keeps trailing whitespace of an unterminated string", () => {
		const parser = new StreamingJsonParser();
		parser.append('{"code":"x\t\t  ');
		expect(parser.snapshot()).toEqual({ code: "x\t\t  " });
	});

	it("keeps raw control characters and invalid escapes visible while streaming", () => {
		const parser = new StreamingJsonParser();
		parser.append('{"a":"x\ny \\d \\u12"');
		expect(parser.snapshot()).toEqual({ a: "x\ny \\d \\u12" });
	});

	it("keeps invalid \\u escapes literal without dropping fields (#10868)", () => {
		expect(finalSnapshot(String.raw`{"path":"a.tex","content":"\usepackage{x}","mode":"w"}`, 1)).toEqual({
			path: "a.tex",
			content: "\\usepackage{x}",
			mode: "w",
		});
		expect(finalSnapshot(String.raw`{"text":"caf\u00e9 \url"}`, 3)).toEqual({ text: "café \\url" });
		const parser = new StreamingJsonParser();
		parser.append(String.raw`{"text":"ab\u00`);
		expect(parser.snapshot()).toEqual({ text: "ab" });
	});

	it("makes `__proto__` an own member, as JSON.parse does", () => {
		const text = '{"__proto__":{"polluted":true},"b":{"__proto__":"x"}}';
		for (let split = 0; split <= text.length; split++) {
			const parser = new StreamingJsonParser();
			parser.append(text.slice(0, split));
			const partial = parser.snapshot() as { [key: string]: JsonValue } | undefined;
			if (partial !== undefined) expect(Object.getPrototypeOf(partial)).toBe(Object.prototype);
			parser.append(text.slice(split));
			const value = parser.snapshot() as { [key: string]: JsonValue };
			expect(value).toEqual(JSON.parse(text));
			expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
			expect(Object.hasOwn(value, "__proto__")).toBe(true);
		}
		expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
	});

	it("keeps the last value of a duplicate key in the first key's position, as JSON.parse does", () => {
		const text = '{"a":1,"b":2,"a":"three"}';
		expect(Object.keys(finalSnapshot(text, 1) as object)).toEqual(Object.keys(JSON.parse(text)));
		expect(finalSnapshot(text, 1)).toEqual(JSON.parse(text));
	});
});

/** Expected values of the inputs, from other partial-JSON parsers' public test suites (see each table's source). */
type Vector = readonly [input: string, expected: JsonValue | undefined];

// partial-json (MIT, https://github.com/promplate/partial-json-parser-js/blob/main/tests/examples.test.js), with every
// partial type allowed, as parseStreamingJson uses it.
const PARTIAL_JSON_VECTORS: readonly Vector[] = [
	['"', ""],
	['["', [""]],
	['{"": "', { "": "" }],
	["n", null],
	["t", true],
	["f", false],
	["0", 0],
	["-1.25e+4", -1.25e4],
	["-1.25e+", -1.25],
	["-1.25e", -1.25],
	// Differences, documented in streaming-json.ts: an invalid escape stays visible (partial-json cuts the string at
	// the backslash), and `Infinity`/`NaN` words are not JSON and are dropped.
	['" \\x12', " \\x12"],
	["I", undefined],
	["-I", undefined],
	["N", undefined],
];

// Vercel AI SDK fixJson (Apache-2.0, https://github.com/vercel/ai/blob/main/packages/ai/src/util/fix-json.test.ts):
// the expected values are JSON.parse() of its repaired texts.
const FIX_JSON_VECTORS: readonly Vector[] = [
	["", undefined],
	["nul", null],
	["t", true],
	["fals", false],
	["12.2", 12.2],
	["-12", -12],
	["-", undefined],
	["2.5e", 2.5],
	["2.5e-", 2.5],
	["2.5e3", 2.5e3],
	["-2.5e3", -2.5e3],
	["2.5E", 2.5],
	["2.5E-", 2.5],
	["2.5E3", 2.5e3],
	["-2.5E3", -2.5e3],
	["12.34e", 12.34],
	["5e", 5],
	['"abc', "abc"],
	['"value with \\"quoted\\" text and \\\\ escape', 'value with "quoted" text and \\ escape'],
	['"value with \\', "value with "],
	['"\\u', ""],
	['"\\u12', ""],
	['"text \\u00', "text "],
	['{"a":"\\u12', { a: "" }],
	['"value with unicode \u003C"', "value with unicode <"],
	["[", []],
	["[[1], [2", [[1], [2]]],
	['[["1"], ["2', [["1"], ["2"]]],
	["[[false], [nu", [[false], [null]]],
	["[[[]], [[]", [[[]], [[]]]],
	["[[{}], [{", [[{}], [{}]]],
	["[1, ", [1]],
	["[[], 123", [[], 123]],
	['{"key":', {}],
	['{"a": {"b": 1}, "c": {"d": 2', { a: { b: 1 }, c: { d: 2 } }],
	['{"a": {"b": "1"}, "c": {"d": 2', { a: { b: "1" }, c: { d: 2 } }],
	['{"a": {"b": false}, "c": {"d": 2', { a: { b: false }, c: { d: 2 } }],
	['{"a": {"b": []}, "c": {"d": 2', { a: { b: [] }, c: { d: 2 } }],
	['{"a": {"b": {}}, "c": {"d": 2', { a: { b: {} }, c: { d: 2 } }],
	['{"ke', {}],
	['{"k1": 1, "k2', { k1: 1 }],
	['{"k1": 1, "k2":', { k1: 1 }],
	['{"key": "value"  ', { key: "value" }],
	['{"a": {"b": {}', { a: { b: {} } }],
	["[1, [2, 3, [", [1, [2, 3, []]]],
	["[false, [true, [", [false, [true, []]]],
	['{"key": {"subKey":', { key: {} }],
	['{"key": 123, "key2": {"subKey":', { key: 123, key2: {} }],
	['{"key": null, "key2": {"subKey":', { key: null, key2: {} }],
	['{"key": [1, 2, {', { key: [1, 2, {}] }],
	['[1, 2, {"key": "value",', [1, 2, { key: "value" }]],
	['{"a": {"b": ["c", {"d": "e",', { a: { b: ["c", { d: "e" }] } }],
	['{"a": {"b": {"c": {"d":', { a: { b: { c: {} } } }],
	['{"a": 1, "b": [', { a: 1, b: [] }],
	['{"a": 1, "b": {', { a: 1, b: {} }],
	['{"a": 1, "b": "', { a: 1, b: "" }],
	[
		'{\n  "a": [\n    {\n      "a1": "v1",\n      "a2": "v2",\n      "a3": "v3"\n    }\n  ],\n  "b": [\n    {\n      "b1": "n',
		{ a: [{ a1: "v1", a2: "v2", a3: "v3" }], b: [{ b1: "n" }] },
	],
	['{"type":"div","children":[{"type":"Card","props":{}', { type: "div", children: [{ type: "Card", props: {} }] }],
	// Difference: fixJson completes `12.` to 12; like parseStreamingJson, a number cut after its dot is omitted.
	["12.", undefined],
	["12.e", undefined],
];

describe("StreamingJsonParser ported test vectors", () => {
	it.each([...PARTIAL_JSON_VECTORS, ...FIX_JSON_VECTORS])("reads %j", (input, expected) => {
		for (const size of [input.length || 1, 1, 2]) {
			expect(finalSnapshot(input, size)).toEqual(expected);
		}
	});

	it("reads every JSONTestSuite document JSON.parse accepts exactly like it, and never throws on the rest", () => {
		const suite = JSON.parse(
			readFileSync(new URL("../../../data/json-test-suite.json", import.meta.url), "utf8"),
		) as {
			files: Record<string, string>;
		};
		for (const [name, base64] of Object.entries(suite.files)) {
			const text = Buffer.from(base64, "base64").toString("utf8");
			let expected: JsonValue | undefined;
			try {
				expected = JSON.parse(text) as JsonValue;
			} catch {
				expected = undefined;
			}
			for (const size of [text.length || 1, 1, 3]) {
				const snapshot = finalSnapshot(text, size);
				if (expected !== undefined) expect(snapshot, name).toEqual(expected);
				else expectJson(snapshot, name);
			}
		}
	});
});
