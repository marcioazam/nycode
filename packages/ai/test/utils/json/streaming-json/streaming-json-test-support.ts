// Generators, reference parsers and drivers shared by the StreamingJsonParser tests of this directory.

import { expect } from "vitest";
import type { JsonValue } from "../../../../src/types/json.ts";
import { StreamingJsonParser } from "../../../../src/utils/json/streaming-json.ts";

// #9265: streamed tool-call arguments were re-parsed in full on every delta.

/** Seeded random numbers, so every run checks the same documents. */
export function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) & 0x7fffffff;
		return state / 0x7fffffff;
	};
}

export type Random = () => number;

export const pick = <T>(rand: Random, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

const STRING_PIECES = [
	"a",
	"b",
	"x y",
	" ",
	"\n",
	"\t",
	"\\",
	'"',
	"/",
	"é",
	"😀",
	"\u0001",
	"\u001f",
	"\u2028",
	"{",
	"]",
	",",
];

function randomString(rand: Random): string {
	let text = "";
	const length = Math.floor(rand() * 6);
	for (let index = 0; index < length; index++) text += pick(rand, STRING_PIECES);
	return text;
}

function randomScalar(rand: Random): JsonValue {
	return pick(rand, [
		() => randomString(rand),
		() => Math.floor(rand() * 2000) - 1000,
		() => rand() * 100,
		() => 1e21,
		() => -5e-8,
		() => -0,
		() => 0,
		() => true,
		() => false,
		() => null,
	])();
}

function randomValue(rand: Random, depth: number): JsonValue {
	const roll = rand();
	if (depth > 3 || roll < 0.3) return randomScalar(rand);
	if (roll < 0.65) {
		const members: { [key: string]: JsonValue } = {};
		const count = Math.floor(rand() * 4);
		for (let index = 0; index < count; index++) members[randomString(rand)] = randomValue(rand, depth + 1);
		return members;
	}
	return Array.from({ length: Math.floor(rand() * 4) }, () => randomValue(rand, depth + 1));
}

/** JSON text of `value`, with random insignificant whitespace when `spaced`. */
function render(value: JsonValue, rand: Random, spaced: boolean): string {
	const space = () => (spaced ? pick(rand, ["", "", " ", "\n  ", "\t", "\r\n"]) : "");
	if (Array.isArray(value)) {
		return `[${space()}${value.map((item) => render(item, rand, spaced)).join(`${space()},${space()}`)}${space()}]`;
	}
	if (value !== null && typeof value === "object") {
		const members = Object.entries(value).map(
			([key, item]) => `${JSON.stringify(key)}${space()}:${space()}${render(item, rand, spaced)}`,
		);
		return `{${space()}${members.join(`${space()},${space()}`)}${space()}}`;
	}
	// JSON.stringify(-0) is "0"; keep the sign so the text parses back to the same value.
	return Object.is(value, -0) ? "-0" : JSON.stringify(value);
}

export function randomDocuments(seed: number, count: number, spaced: boolean): string[] {
	const rand = random(seed);
	return Array.from({ length: count }, () =>
		render(
			rand() < 0.8 ? { path: randomString(rand), args: randomValue(rand, 0) } : randomValue(rand, 0),
			rand,
			spaced,
		),
	);
}

/** Whether the reference shows unterminated numbers and literals, as snapshots do; changes leave them out. */
let pendingScalars = true;

/**
 * Reference for `StreamingJsonParser` on a prefix of valid JSON (strings may also hold raw control characters and
 * invalid escapes): a plain recursive-descent reading of the whole prefix that follows the documented rules. It is
 * written independently of the incremental parser so the two check each other.
 */
export function referenceSnapshot(text: string, options: { pendingScalars?: boolean } = {}): JsonValue | undefined {
	pendingScalars = options.pendingScalars ?? true;
	const read = readValue(text, skipSpace(text, 0));
	return read === undefined ? undefined : read.value;
}

type Read = { readonly value: JsonValue; readonly complete: boolean; readonly end: number };

const SPACE = " \t\n\r";

function skipSpace(text: string, start: number): number {
	let index = start;
	while (index < text.length && SPACE.includes(text[index]!)) index++;
	return index;
}

function readValue(text: string, start: number): Read | undefined {
	if (start >= text.length) return undefined;
	const char = text[start];
	if (char === '"') return readString(text, start);
	if (char === "{") return readObject(text, start);
	if (char === "[") return readArray(text, start);
	return readScalar(text, start);
}

const SIMPLE: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

function readString(text: string, start: number): Read & { readonly value: string } {
	let value = "";
	let index = start + 1;
	while (index < text.length) {
		const char = text[index]!;
		if (char === '"') return { value, complete: true, end: index + 1 };
		if (char !== "\\") {
			value += char;
			index++;
			continue;
		}
		const next = text[index + 1];
		if (next === undefined) return { value, complete: false, end: text.length };
		if (SIMPLE[next] !== undefined) {
			value += SIMPLE[next];
			index += 2;
			continue;
		}
		if (next === "u") {
			let end = index + 2;
			while (end < index + 6 && end < text.length && /[0-9a-fA-F]/.test(text[end]!)) end++;
			if (end === index + 6) {
				value += String.fromCharCode(Number.parseInt(text.slice(index + 2, end), 16));
				index = end;
				continue;
			}
			if (end === text.length) return { value, complete: false, end };
			// Not four hex digits: the escape stays literal and the next character is read normally.
			value += text.slice(index, end);
			index = end;
			continue;
		}
		// Invalid escape: the backslash stays literal and the next character is read normally.
		value += "\\";
		index++;
	}
	return { value, complete: false, end: text.length };
}

function setOwn(members: { [key: string]: JsonValue }, key: string, value: JsonValue): void {
	Object.defineProperty(members, key, { value, writable: true, enumerable: true, configurable: true });
}

function readObject(text: string, start: number): Read {
	const members: { [key: string]: JsonValue } = {};
	const partial = { value: members, complete: false, end: text.length };
	let index = skipSpace(text, start + 1);
	if (index >= text.length) return partial;
	if (text[index] === "}") return { value: members, complete: true, end: index + 1 };
	for (;;) {
		if (text[index] !== '"') throw new Error(`reference reads valid JSON only: ${JSON.stringify(text)}`);
		const key = readString(text, index);
		if (!key.complete) return partial;
		index = skipSpace(text, key.end);
		if (index >= text.length) return partial;
		index = skipSpace(text, index + 1);
		const member = readValue(text, index);
		if (member === undefined) return partial;
		setOwn(members, key.value, member.value);
		if (!member.complete) return partial;
		index = skipSpace(text, member.end);
		if (index >= text.length) return partial;
		if (text[index] === "}") return { value: members, complete: true, end: index + 1 };
		index = skipSpace(text, index + 1);
		if (index >= text.length) return partial;
	}
}

function readArray(text: string, start: number): Read {
	const elements: JsonValue[] = [];
	const partial = { value: elements, complete: false, end: text.length };
	let index = skipSpace(text, start + 1);
	if (index >= text.length) return partial;
	if (text[index] === "]") return { value: elements, complete: true, end: index + 1 };
	for (;;) {
		const element = readValue(text, index);
		if (element === undefined) return partial;
		elements.push(element.value);
		if (!element.complete) return partial;
		index = skipSpace(text, element.end);
		if (index >= text.length) return partial;
		if (text[index] === "]") return { value: elements, complete: true, end: index + 1 };
		index = skipSpace(text, index + 1);
		if (index >= text.length) return partial;
	}
}

function readScalar(text: string, start: number): Read | undefined {
	let end = start;
	while (end < text.length && !`${SPACE},:{}[]"`.includes(text[end]!)) end++;
	const token = text.slice(start, end);
	if (end < text.length) return { value: JSON.parse(token) as JsonValue, complete: true, end };
	if (!pendingScalars) return undefined;
	// At the end of the text: a literal prefix, a number, or a number whose exponent has no digits yet.
	for (const [literal, value] of [
		["true", true],
		["false", false],
		["null", null],
	] as const) {
		if (literal.startsWith(token)) return { value, complete: false, end };
	}
	if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(token))
		return { value: Number(token), complete: false, end };
	const mantissa = /^(-?(?:0|[1-9]\d*)(?:\.\d+)?)[eE][+-]?$/.exec(token);
	return mantissa === null ? undefined : { value: Number(mantissa[1]), complete: false, end };
}

type Step = { readonly read: string; readonly snapshot: JsonValue | undefined; readonly copy: JsonValue | undefined };

/** Feed `text` in pieces; returns the snapshot after each piece, a copy taken right then, and the text read by then. */
export function stream(text: string, chunkSize: number | Random): Step[] {
	const parser = new StreamingJsonParser();
	const steps: Step[] = [];
	for (let index = 0; index < text.length; ) {
		const size = typeof chunkSize === "number" ? chunkSize : 1 + Math.floor(chunkSize() * 12);
		parser.append(text.slice(index, index + size));
		index += size;
		const snapshot = parser.snapshot();
		steps.push({ read: text.slice(0, index), snapshot, copy: structuredClone(snapshot) });
	}
	return steps;
}

export function finalSnapshot(text: string, chunkSize = text.length || 1): JsonValue | undefined {
	return stream(text, chunkSize).at(-1)?.snapshot;
}

export const CHUNK_SIZES: readonly (number | "random")[] = [1, 2, 3, 7, "random"];

/** A stable seed from the text, so random chunk sizes differ per document. */
export function read32(text: string): number {
	let hash = 7;
	for (let index = 0; index < text.length; index++) hash = (hash * 31 + text.charCodeAt(index)) | 0;
	return Math.abs(hash) + 1;
}

/** Asserts `value` is plain, finite JSON data: what consumers such as Durable's strict JSON copy accept. */
export function expectJson(value: JsonValue | undefined, label: string): void {
	if (value === undefined || value === null || typeof value === "string" || typeof value === "boolean") return;
	if (typeof value === "number") {
		expect(Number.isFinite(value), label).toBe(true);
		return;
	}
	expect([Object.prototype, Array.prototype], label).toContain(Object.getPrototypeOf(value));
	for (const item of Object.values(value)) expectJson(item, label);
}
