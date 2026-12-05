// StreamingJsonParser malformed text, changes and cost, and ToolCallArgumentsStream.

import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../../../src/types/json.ts";
import { parseToolCallArguments } from "../../../../src/utils/json/json-parse.ts";
import {
	type JsonChange,
	StreamingJsonParser,
	ToolCallArgumentsStream,
} from "../../../../src/utils/json/streaming-json.ts";
import { allocatedBytes, collectGarbage } from "../../../gc-measurement/gc-measurement.ts";
import {
	CHUNK_SIZES,
	expectJson,
	finalSnapshot,
	pick,
	type Random,
	random,
	randomDocuments,
	read32,
	referenceSnapshot,
	stream,
} from "./streaming-json-test-support.ts";

describe("StreamingJsonParser malformed text", () => {
	const MALFORMED = [
		'{"a":1 "b":2}',
		'{"a" 1, "b": 2}',
		"{a:1, 'b': 2}",
		'{"a":1,,"b":2,}',
		"[1 2, , 3,]",
		'{"a":[1,2}, "b":3]',
		"]]]}}}{",
		'{"a":NaN,"b":Infinity,"c":-Infinity,"d":undefined,"e":1}',
		'{"a":01,"b":1.,"c":.5,"d":+1,"e":0x10,"f":1e}',
		'{"a":"x"} trailing garbage {"b":2}',
		'{"a": tru, "b": nulll, "c": falsey}',
		'{"a":{"b":{"c":',
		'{"a\\": 1}',
		'"unterminated \\',
		'// comment\n{"a":1}',
		'\u0000{\u0001"a"\u0002:\u00031}',
		'{"a":"x"}}}]]]',
	];

	it("never throws, keeps snapshots plain JSON and unchanged, at every chunk size", () => {
		for (const text of MALFORMED) {
			for (const size of CHUNK_SIZES) {
				const steps = stream(text, size === "random" ? random(read32(text)) : size);
				for (const { snapshot, copy } of steps) {
					expectJson(snapshot, text);
					expect(snapshot).toEqual(copy);
				}
				// Every chunk size reads malformed text the same way.
				expect(steps.at(-1)?.snapshot, text).toEqual(finalSnapshot(text));
			}
		}
	});

	it("tolerates missing commas and colons and drops values in invalid positions", () => {
		expect(finalSnapshot('{"a":1 "b":2}')).toEqual({ a: 1, b: 2 });
		expect(finalSnapshot('{"a" 1, "b": 2}')).toEqual({ a: 1, b: 2 });
		expect(finalSnapshot("[1 2, , 3,]")).toEqual([1, 2, 3]);
		expect(finalSnapshot('{"a":NaN,"b":Infinity,"e":1}')).toEqual({ e: 1 });
		expect(finalSnapshot('{"a":"x"} trailing garbage {"b":2}')).toEqual({ a: "x" });
	});

	it("survives random corruption of valid documents", () => {
		const rand = random(7);
		const noise = ['"', "\\", "{", "}", "[", "]", ",", ":", "x", "1", "-", "\n", "t"];
		for (const text of randomDocuments(8, 300, true)) {
			const characters = [...text];
			for (let edit = 0; edit < 3; edit++) {
				const at = Math.floor(rand() * (characters.length + 1));
				if (rand() < 0.5) characters.splice(at, 1);
				else characters.splice(at, 0, pick(rand, noise));
			}
			const corrupted = characters.join("");
			for (const { snapshot } of stream(corrupted, random(read32(corrupted)))) expectJson(snapshot, corrupted);
			// The changes keep a copy equal to the parser's own value, malformed or not.
			const parser = new StreamingJsonParser();
			const mirror = new Mirror();
			for (let index = 0; index < corrupted.length; index += 4)
				mirror.apply(parser.append(corrupted.slice(index, index + 4)));
			// A space ends a number or literal at the end, which snapshots show and changes do not report yet.
			mirror.apply(parser.append(" "));
			expect(mirror.value, corrupted).toEqual(parser.snapshot());
		}
	});
});

/** A copy of a value kept current by applying the parser's changes, as a writer such as Durable keeps one. */
class Mirror {
	value: JsonValue | undefined = undefined;

	apply(changes: readonly JsonChange[]): void {
		for (const change of changes) {
			const key = change.path.at(-1);
			let parent = this.value as Record<string | number, JsonValue>;
			for (const segment of change.path.slice(0, -1)) parent = parent[segment] as Record<string | number, JsonValue>;
			if (change.kind === "set") {
				const value = structuredClone(change.value);
				if (key === undefined) this.value = value;
				else parent[key] = value;
			} else if (key === undefined) {
				this.value = `${this.value as string}${change.text}`;
			} else {
				parent[key] = `${parent[key] as string}${change.text}`;
			}
		}
	}
}

/** Feed `text` in pieces into a parser and a mirror of its changes; checks the mirror after each piece. */
function mirrorStream(text: string, size: number | Random): Mirror {
	const parser = new StreamingJsonParser();
	const mirror = new Mirror();
	for (let index = 0; index < text.length; ) {
		const length = typeof size === "number" ? size : 1 + Math.floor(size() * 12);
		mirror.apply(parser.append(text.slice(index, index + length)));
		index += length;
		// Changes leave out unterminated numbers and literals, which snapshots show.
		expect(mirror.value, JSON.stringify(text.slice(0, index))).toEqual(
			referenceSnapshot(text.slice(0, index), { pendingScalars: false }),
		);
	}
	return mirror;
}

describe("StreamingJsonParser changes", () => {
	it("keep a copy equal to the value read so far, at every chunk size, and to JSON.parse at the end", () => {
		for (const text of randomDocuments(9, 200, true)) {
			for (const size of CHUNK_SIZES) {
				const mirror = mirrorStream(text, size === "random" ? random(read32(text)) : size);
				expect(mirror.value, text).toEqual(JSON.parse(text));
			}
		}
	});

	it("report a number that ends and a string that starts in one piece, in order", () => {
		const parser = new StreamingJsonParser();
		expect(parser.append('{"n":1')).toEqual([{ kind: "set", path: [], value: {} }]);
		expect(parser.append('2,"s":"ab')).toEqual([
			{ kind: "set", path: ["n"], value: 12 },
			{ kind: "set", path: ["s"], value: "ab" },
		]);
		expect(parser.append('c","t":tru')).toEqual([{ kind: "append", path: ["s"], text: "c" }]);
		expect(parser.append("e}")).toEqual([{ kind: "set", path: ["t"], value: true }]);
		expect(parser.append(' {"ignored":1}')).toEqual([]);
	});

	it("report nested objects and arrays as empty containers, then their members and items", () => {
		const parser = new StreamingJsonParser();
		expect(parser.append('{"a":[1,{"b":["x"')).toEqual([
			{ kind: "set", path: [], value: {} },
			{ kind: "set", path: ["a"], value: [] },
			{ kind: "set", path: ["a", 0], value: 1 },
			{ kind: "set", path: ["a", 1], value: {} },
			{ kind: "set", path: ["a", 1, "b"], value: [] },
			{ kind: "set", path: ["a", 1, "b", 0], value: "x" },
		]);
		expect(parser.append(',"y')).toEqual([{ kind: "set", path: ["a", 1, "b", 1], value: "y" }]);
		expect(parser.append('z"]}],"a":"again"}')).toEqual([
			{ kind: "append", path: ["a", 1, "b", 1], text: "z" },
			{ kind: "set", path: ["a"], value: "again" },
		]);
	});

	it("hold split escapes back and report their decoded text once complete", () => {
		const text = String.raw`{"a":"x\u00e9\n\\\"\ud83d\ude00\q"}`;
		const expected = (JSON.parse(String.raw`{"a":"x\u00e9\n\\\"\ud83d\ude00\\q"}`) as { a: string }).a;
		for (let first = 1; first < text.length; first++) {
			for (let second = first; second < text.length; second++) {
				const parser = new StreamingJsonParser();
				const mirror = new Mirror();
				for (const piece of [text.slice(0, first), text.slice(first, second), text.slice(second)]) {
					mirror.apply(parser.append(piece));
				}
				expect(mirror.value).toEqual({ a: expected });
			}
		}
		const parser = new StreamingJsonParser();
		parser.append('{"a":"x');
		expect(parser.append("\\u00")).toEqual([]);
		expect(parser.append("e9")).toEqual([{ kind: "append", path: ["a"], text: "é" }]);
	});

	it("report a container nested deeper than 32 levels once, whole, when it closes", () => {
		const depth = 40;
		const text = `${'{"a":'.repeat(depth)}"deep"${"}".repeat(depth)}`;
		const parser = new StreamingJsonParser();
		const mirror = new Mirror();
		for (let index = 0; index < text.length; index += 3) mirror.apply(parser.append(text.slice(index, index + 3)));
		expect(mirror.value).toEqual(JSON.parse(text));
		const changes = new StreamingJsonParser().append(text);
		// The containers down to path length 32, then the one at length 32 again, whole, as it closes.
		expect(changes).toHaveLength(34);
		const last = changes.at(-1)!;
		expect(last.kind === "set" && last.path.length).toBe(32);
		expect(last.kind === "set" && last.value).toEqual(JSON.parse(text.slice(32 * 5, -32)));
	});

	it("report nothing for values in invalid positions and text after the root", () => {
		const parser = new StreamingJsonParser();
		expect(parser.append('{"a":1 2, "b" "x"}')).toEqual([
			{ kind: "set", path: [], value: {} },
			{ kind: "set", path: ["a"], value: 1 },
			{ kind: "set", path: ["b"], value: "x" },
		]);
		expect(parser.append('{"c":3}')).toEqual([]);
	});
});

describe("StreamingJsonParser cost", () => {
	const content = Array.from(
		{ length: 20_000 },
		(_, line) => `const line${line} = "value ${line}"; // \\ done\n`,
	).join("");

	/** `write`-style arguments with `size` characters of file content, streamed in 32-character deltas. */
	const writeArguments = (size: number) => JSON.stringify({ path: "/src/file.ts", content: content.slice(0, size) });

	async function streamAllocation(text: string, delta: number): Promise<number> {
		return allocatedBytes(() => {
			const args = new ToolCallArgumentsStream();
			for (let index = 0; index < text.length; index += delta) args.append(text.slice(index, index + delta));
			return args.finish();
		});
	}

	it("allocates linearly in the streamed text, never per accumulated text", async () => {
		const small = writeArguments(50_000);
		const large = writeArguments(500_000);
		const smallBytes = await streamAllocation(small, 32);
		const largeBytes = await streamAllocation(large, 32);
		// Measured about 15 bytes per character; re-parsing the accumulated text cost about 1 MB per character.
		expect(largeBytes / large.length).toBeLessThan(200);
		// Ten times the text: linear growth is about 10x, quadratic about 100x.
		expect(largeBytes / smallBytes).toBeLessThan(20);
	});

	it("keeps very large open arrays linear by letting their preview lag", async () => {
		const elements = (count: number) => JSON.stringify({ items: Array.from({ length: count }, (_, index) => index) });
		const small = elements(10_000);
		const large = elements(100_000);
		const smallBytes = await streamAllocation(small, 16);
		const largeBytes = await streamAllocation(large, 16);
		expect(largeBytes / large.length).toBeLessThan(2000);
		expect(largeBytes / smallBytes).toBeLessThan(20);

		const parser = new StreamingJsonParser();
		let shown = 0;
		for (let index = 0; index < large.length; index += 16) {
			parser.append(large.slice(index, index + 16));
			const items = (parser.snapshot() as { items?: number[] } | undefined)?.items ?? [];
			// The preview only moves forward.
			expect(items.length).toBeGreaterThanOrEqual(shown);
			shown = items.length;
		}
		expect(parser.snapshot()).toEqual(JSON.parse(large));
	});

	it("reads deep nesting without recursion and in linear time", () => {
		const depth = 200_000;
		const text = `${"[".repeat(depth)}1${"]".repeat(depth)}`;
		const started = performance.now();
		const parser = new StreamingJsonParser();
		for (let index = 0; index < text.length; index += 7) {
			parser.append(text.slice(index, index + 7));
			parser.snapshot();
		}
		let value = parser.snapshot();
		for (let level = 0; level < depth; level++) value = (value as JsonValue[])[0]!;
		expect(value).toBe(1);
		expect(performance.now() - started).toBeLessThan(5_000);
	});

	it("reads one huge piece, such as a provider's complete arguments, in linear time", async () => {
		const text = writeArguments(500_000);
		const bytes = await allocatedBytes(() => {
			const parser = new StreamingJsonParser();
			parser.append(text);
			return parser.snapshot();
		});
		expect(bytes / text.length).toBeLessThan(100);
	});
});

describe("ToolCallArgumentsStream", () => {
	it("shows partial arguments as an object and finishes with one full parse", () => {
		const args = new ToolCallArgumentsStream();
		expect(args.append("  ")).toEqual({});
		expect(args.append('{"path":"a.ts","content":"x')).toEqual({ path: "a.ts", content: "x" });
		const before = args.append("y");
		expect(args.append("")).toBe(before);
		expect(args.text).toBe('  {"path":"a.ts","content":"xy');
		expect(args.finish()).toEqual(parseToolCallArguments('  {"path":"a.ts","content":"xy'));
		args.append('"}');
		expect(args.finish()).toEqual({ arguments: { path: "a.ts", content: "xy" } });
	});

	it("shows non-object roots as no arguments yet", () => {
		const args = new ToolCallArgumentsStream();
		expect(args.append("[1,2")).toEqual({});
		args.append("]");
		expect(args.finish().argumentsError).toMatch(/^Tool arguments must be a JSON object/);
	});

	it("replaces the text with the provider's complete text, returning the missing piece", () => {
		const args = new ToolCallArgumentsStream();
		args.append('{"a":"x');
		expect(args.replace('{"a":"xyz"}')).toEqual({ delta: 'yz"}', arguments: { a: "xyz" } });
		expect(args.replace('{"b":2}')).toEqual({ delta: undefined, arguments: { b: 2 } });
		expect(args.text).toBe('{"b":2}');
	});

	it("is collected with its snapshots once the stream is dropped", async () => {
		const references: WeakRef<object>[] = [];
		(() => {
			const args = new ToolCallArgumentsStream();
			for (let index = 0; index < 100; index++) references.push(new WeakRef(args.append(`{"a${index}":"${index}`)));
			references.push(new WeakRef(args));
		})();
		await collectGarbage();
		expect(references.filter((reference) => reference.deref() !== undefined)).toEqual([]);
	});
});
