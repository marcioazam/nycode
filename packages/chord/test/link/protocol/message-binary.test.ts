// The binary codec of the link protocol: its frame layout, allocation per encode and its short, medium and long
// strings (split from `message.test.ts` for the 800-line limit).

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { Message as PublicMessage } from "../../../src/index.ts";
import { binaryCodec, DeflatedPart, jsonPart, type Message, parsePart } from "../../../src/link/internal.ts";
import { incarnation, plain, server } from "./message-fixtures.ts";

// The allocation tests collect garbage between runs; the original file got this flag through `support/links.ts`.
setFlagsFromString("--expose-gc");

describe("the binary codec", () => {
	it("writes ids as varints, the incarnation as 16 and the fingerprint as 8 raw bytes, no outer length", () => {
		expect(binaryCodec.encode({ kind: "hello", protocol: 1, incarnation, calls: 1 })).toHaveLength(1 + 1 + 16 + 1);
		// No call window is written as 0 (a window is at least 1) and read back as absent.
		const none = binaryCodec.encode({ kind: "hello", protocol: 1, incarnation });
		expect(none.at(-1)).toBe(0);
		expect(binaryCodec.decode(none)).toEqual({ kind: "hello", protocol: 1, incarnation });
		expect([...binaryCodec.encode({ kind: "release", hold: 300 })]).toEqual([2, 0xac, 0x02]);
		const hold = binaryCodec.encode({
			kind: "hold",
			hold: 0,
			type: "t",
			version: 1,
			fingerprint: "0123456789abcdef",
			params: "{}",
			address: server,
		});
		// kind, id, type, version, fingerprint, params, the address's kind and params, the optional fields' flags
		expect(hold).toHaveLength(1 + 1 + 2 + 1 + 8 + 3 + 7 + 3 + 1);
		expect([...binaryCodec.encode({ kind: "ack" })]).toEqual([13]);
		// An event ack: the kind byte's third flag, then its count (a state ack stays one byte).
		expect([...binaryCodec.encode({ kind: "ack", events: 3 })]).toEqual([13 | 0x20, 3]);
		expect(binaryCodec.decode(binaryCodec.encode({ kind: "ack", events: 3 }))).toEqual({ kind: "ack", events: 3 });
		expect(() => binaryCodec.decode(new Uint8Array([14 | 0x20, 1]))).toThrow("binary: an unknown kind");
		// An origin: the kind byte's high bit, then the origin as a varint.
		expect([...binaryCodec.encode({ kind: "ack", origin: 300 })]).toEqual([13 | 0x80, 0xac, 0x02]);
		expect([...binaryCodec.encode({ kind: "closed", origin: 1 })]).toEqual([14 | 0x80, 1]);
	});

	it("writes a failure's cause as one byte, 0 transient, 1 broken, 2 waiting, 3 denied (slice 14 §2.4); refuses another", () => {
		const error = { kind: "chord", error: { code: "unavailable", message: "m" } } as const;
		const failed = (kind: "transient" | "broken" | "waiting" | "denied"): Message => ({
			kind: "failed",
			hold: 0,
			cause: { kind, error },
		});
		expect(
			["transient", "broken", "waiting", "denied"].map((kind) => binaryCodec.encode(failed(kind as "denied"))[2]),
		).toEqual([0, 1, 2, 3]);
		const unknown = binaryCodec.encode(failed("waiting"));
		unknown[2] = 4;
		expect(() => binaryCodec.decode(unknown)).toThrow("an unknown failure kind");
	});

	it("costs a state entry without retirements or fresh members no byte: the failure count times four, plus one and two when they follow", () => {
		const state = (retired: number[], fresh: { member: number; n: number }[] = []): Message => ({
			kind: "state",
			holds: [{ hold: 0, members: [], failed: [], retired, fresh }],
		});
		// kind, entry count, hold, member count, failures (0 times four)
		expect([...binaryCodec.encode(state([]))]).toEqual([6, 1, 0, 0, 0]);
		// the low bit set, then the retired count and member
		expect([...binaryCodec.encode(state([3]))]).toEqual([6, 1, 0, 0, 1, 1, 3]);
		// the next bit set, then the fresh count, member and follow set number (ERNDL-1242); both: retired first
		const fresh = [{ member: 2, n: 5 }];
		expect([...binaryCodec.encode(state([], fresh))]).toEqual([6, 1, 0, 0, 2, 1, 2, 5]);
		expect([...binaryCodec.encode(state([3], fresh))]).toEqual([6, 1, 0, 0, 3, 1, 3, 1, 2, 5]);
		expect(binaryCodec.decode(binaryCodec.encode(state([3], fresh)))).toEqual(state([3], fresh));
		const first = binaryCodec.decode(binaryCodec.encode(state([])));
		const second = binaryCodec.decode(binaryCodec.encode(state([])));
		const entry = (message: Message) => (message as Extract<Message, { kind: "state" }>).holds[0]!;
		// No allocation per message: decoded entries without retirements or fresh members share one empty list each.
		expect(entry(first).retired).toBe(entry(second).retired);
		expect(entry(first).fresh).toBe(entry(second).fresh);
	});

	it("prefixes a part with its length doubled, plus one when it is deflated", () => {
		const plain = binaryCodec.encode({ kind: "result", call: 0, value: "12" });
		const deflated = binaryCodec.encode({ kind: "result", call: 0, value: new DeflatedPart(new Uint8Array([7, 8])) });
		// kind, call, payload flags, prefix, bytes
		expect([...plain]).toEqual([8, 0, 1, 4, 0x31, 0x32]);
		expect([...deflated]).toEqual([8, 0, 1, 5, 7, 8]);
	});

	it("decodes parts as views of the message, never parsing them: a malformed part decodes", () => {
		const part = new TextEncoder().encode("{not json");
		const bytes = binaryCodec.encode({ kind: "result", call: 0, value: part });
		const decoded = binaryCodec.decode(bytes) as Extract<Message, { kind: "result" }>;
		const value = decoded.value as Uint8Array;
		expect(value.buffer).toBe(bytes.buffer);
		expect(() => parsePart(value)).toThrow();
	});

	it("refuses varints past a safe integer and lengths past the message", () => {
		expect(() => binaryCodec.decode(new Uint8Array([2, ...new Array(8).fill(0xff), 0x7f]))).toThrow(
			"a varint does not fit",
		);
		expect(() => binaryCodec.decode(new Uint8Array([1, 0, 9, 0x61]))).toThrow("the message ends early");
	});

	it("refuses a varint of more than 8 bytes, which would read as no number", () => {
		const state = new Uint8Array([6, ...new Array(150).fill(0x80), 0]);
		expect(() => binaryCodec.decode(state)).toThrow("a varint does not fit");
	});

	it("flags a trace carrier in the kind byte (0x40) and writes it as JSON after the origin", () => {
		const call = binaryCodec.encode({ kind: "call", origin: 2, call: 0, hold: 0, method: 0, trace: { a: "b" } });
		const json = new TextEncoder().encode('{"a":"b"}');
		expect([...call.subarray(0, 3 + json.byteLength)]).toEqual([3 | 0x80 | 0x40, 2, json.byteLength, ...json]);
		const plainCall = binaryCodec.encode({ kind: "call", call: 0, hold: 0, method: 0 });
		expect(plainCall[0]).toBe(3);
	});

	it("flags a call that is old work of a reload in the kind byte (0x20); another kind with that flag is unknown", () => {
		const call = binaryCodec.encode({ kind: "call", call: 0, hold: 0, method: 0, old: true });
		expect(call[0]).toBe(3 | 0x20);
		expect(binaryCodec.decode(call)).toEqual({ kind: "call", call: 0, hold: 0, method: 0, old: true });
		const release = binaryCodec.encode({ kind: "release", hold: 1 });
		release[0]! |= 0x20;
		expect(() => binaryCodec.decode(release)).toThrow("unknown kind");
	});

	it("refuses unknown hold flags", () => {
		const hold = binaryCodec.encode({
			kind: "hold",
			hold: 0,
			type: "t",
			version: 1,
			fingerprint: "0123456789abcdef",
			params: "{}",
			address: server,
		});
		const forged = hold.slice();
		forged[forged.length - 1] = 64;
		expect(() => binaryCodec.decode(forged)).toThrow("unknown hold flags");
	});

	it("returns a right-sized message: a large one keeps no larger backing store", () => {
		const value = jsonPart("x".repeat(500_000));
		// Small fields after the large value: they must not double the buffer the message keeps.
		const members = [
			{ member: 0, value },
			{ member: 1, value: "1" },
		];
		const bytes = binaryCodec.encode({ kind: "bound", holds: [{ hold: 0, granted: [], members, failed: [] }] });
		expect(bytes.buffer.byteLength - bytes.byteLength).toBeLessThanOrEqual(4096);
		const small = binaryCodec.encode({ kind: "release", hold: 1 });
		expect(small.buffer.byteLength).toBe(small.byteLength);
		// A message of about two thirds of the starting buffer keeps no spare room either.
		const medium = binaryCodec.encode({ kind: "result", call: 0, value: jsonPart("x".repeat(160)) });
		expect(medium.buffer.byteLength).toBe(medium.byteLength);
	});

	it("returns messages that share no buffer: a later encode leaves an earlier message as it was", () => {
		const first = binaryCodec.encode({ kind: "result", call: 0, value: '"a"' });
		const copy = [...first];
		binaryCodec.encode({ kind: "result", call: 1, value: '"bbbbbbbb"' });
		expect([...first]).toEqual(copy);
		expect(first.buffer.byteLength).toBe(first.byteLength);
		// A message that grew the kept buffer (5 KiB) is copied out of it too.
		const grown = binaryCodec.encode({ kind: "result", call: 0, value: jsonPart("a".repeat(5_000)) });
		const grownCopy = [...grown];
		binaryCodec.encode({ kind: "result", call: 1, value: jsonPart("b".repeat(5_000)) });
		expect([...grown]).toEqual(grownCopy);
		expect(grown.buffer.byteLength).toBe(grown.byteLength);
	});

	it("writes a fingerprint and an incarnation only as lowercase hex of their length, dashes left out wherever they are", () => {
		const hold = (fingerprint: string, incarnation?: string): Message => ({
			kind: "hold",
			hold: 0,
			type: "t",
			version: 1,
			fingerprint,
			params: "{}",
			address: server,
			...(incarnation === undefined ? {} : { incarnation }),
		});
		for (const bad of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "0123456789abcdeg", ""]) {
			expect(() => binaryCodec.encode(hold(bad))).toThrow(/^binary: not 8 bytes of hex$/);
		}
		const dashed = "0192f5e2-7c3a-7def-8abc-0123456789ab";
		const decoded = binaryCodec.decode(binaryCodec.encode(hold("0123456789abcdef", dashed.replace("-", "--"))));
		expect((decoded as Extract<Message, { kind: "hold" }>).incarnation).toBe(dashed);
		for (const bad of [dashed.slice(1), `${dashed}0`, dashed.toUpperCase(), dashed.replace("0", "x")]) {
			expect(() => binaryCodec.encode(hold("0123456789abcdef", bad))).toThrow(/^binary: not 16 bytes of hex$/);
		}
	});

	it("decodes optional fields in their order and leaves absent ones unset (no key of `undefined`)", () => {
		const incarnation = "0192f5e2-7c3a-7def-8abc-0123456789ab";
		const keys = (message: Message) => Object.keys(binaryCodec.decode(binaryCodec.encode(message)));
		const hold = {
			kind: "hold",
			hold: 0,
			type: "t",
			version: 1,
			fingerprint: "0123456789abcdef",
			params: "{}",
			address: server,
		} as const;
		expect(keys(hold)).toEqual(["kind", "hold", "type", "version", "fingerprint", "params", "address"]);
		expect(
			keys({ ...hold, principal: { kind: "p" }, incarnation, chain: [incarnation], limit: 3, trace: { a: "b" } }),
		).toEqual([
			"kind",
			"hold",
			"type",
			"version",
			"fingerprint",
			"params",
			"address",
			"principal",
			"incarnation",
			"chain",
			"limit",
			"trace",
		]);
		expect(keys({ kind: "call", call: 0, hold: 0, method: 0 })).toEqual(["kind", "call", "hold", "method"]);
		const segments = [new Uint8Array([1])];
		expect(keys({ kind: "call", call: 0, hold: 0, method: 0, args: "[]", segments, old: true })).toEqual([
			"kind",
			"call",
			"hold",
			"method",
			"args",
			"segments",
			"old",
		]);
		expect(keys({ kind: "result", call: 0 })).toEqual(["kind", "call"]);
		expect(keys({ kind: "result", call: 0, value: "1", origin: 2 })).toEqual(["kind", "call", "value", "origin"]);
		const cause = { kind: "broken", error: { kind: "chord", error: { code: "released", message: "" } } } as const;
		expect(keys({ kind: "failed", hold: 0, cause })).toEqual(["kind", "hold", "cause"]);
		expect(keys({ kind: "failed", hold: 0, cause, retryIn: 0 })).toEqual(["kind", "hold", "cause", "retryIn"]);
	});

	it("leaves a decoded message's lists its own: the public type keeps a state entry's failed list mutable", () => {
		const error = { kind: "chord", error: { code: "unavailable", message: "m" } } as const;
		const state: Message = {
			kind: "state",
			holds: [
				{
					hold: 0,
					members: [],
					failed: [
						{ member: 2, error },
						{ member: 1, error },
					],
					retired: [],
					fresh: [],
				},
			],
		};
		const decoded: PublicMessage = binaryCodec.decode(binaryCodec.encode(state));
		// A tool's own sort of what it decoded compiles (a type test) and changes nothing of the codec's.
		if (decoded.kind === "state") for (const entry of decoded.holds) entry.failed.sort((a, b) => a.member - b.member);
		expect((decoded as Extract<Message, { kind: "state" }>).holds[0]!.failed.map(({ member }) => member)).toEqual([
			1, 2,
		]);
	});

	it("allocates about one frame per encode of a frame a little past the kept buffer (review of f17e4a999)", () => {
		const gc = runInNewContext("gc") as () => void;
		const value = new TextEncoder().encode(`"${"x".repeat(1_022)}"`);
		for (const count of [16, 18, 34]) {
			const members = Array.from({ length: count }, (_, member) => ({ member, value }));
			const frame: Message = { kind: "bound", holds: [{ hold: 0, granted: [], members, failed: [] }] };
			const length = binaryCodec.encode(frame).byteLength;
			gc();
			const before = process.memoryUsage().arrayBuffers;
			for (let index = 0; index < 32; index++) binaryCodec.encode(frame);
			// Regrown from the kept buffer at every send, an 18 KiB frame took 80 KB of buffers (the base 36 KB).
			expect((process.memoryUsage().arrayBuffers - before) / 32).toBeLessThan(3 * length);
		}
	});

	it("allocates about one frame for a mid-size frame right after a much larger one (review of 4b2ae2444)", () => {
		const gc = runInNewContext("gc") as () => void;
		const part = (bytes: number) => new TextEncoder().encode(`"${"x".repeat(bytes - 2)}"`);
		const bound = (members: { member: number; value: Uint8Array }[]): Message => ({
			kind: "bound",
			holds: [{ hold: 0, granted: [], members, failed: [] }],
		});
		const large = bound([{ member: 0, value: part(1024 * 1024) }]);
		const mid = bound(Array.from({ length: 20 }, (_, member) => ({ member, value: part(1024) })));
		const length = binaryCodec.encode(mid).byteLength;
		let allocated = 0;
		for (let round = 0; round < 20; round++) {
			binaryCodec.encode(large);
			gc();
			const before = process.memoryUsage().arrayBuffers;
			binaryCodec.encode(mid);
			allocated += process.memoryUsage().arrayBuffers - before;
		}
		// Sized from the large frame before it, each mid-size frame took a MiB.
		expect(allocated / 20).toBeLessThan(3 * length);
	});

	it("allocates about one frame for a frame of many small parts (review of adcbac474)", () => {
		const gc = runInNewContext("gc") as () => void;
		const value = new TextEncoder().encode(`"${"x".repeat(510)}"`);
		const members = Array.from({ length: 2048 }, (_, member) => ({ member, value }));
		const frame: Message = { kind: "bound", holds: [{ hold: 0, granted: [], members, failed: [] }] };
		const length = binaryCodec.encode(frame).byteLength;
		gc();
		const before = process.memoryUsage().arrayBuffers;
		for (let index = 0; index < 8; index++) binaryCodec.encode(frame);
		// Estimated by its parts alone, it fell short by its fields and doubled: four frames.
		expect((process.memoryUsage().arrayBuffers - before) / 8).toBeLessThan(1.5 * length);
	});

	it("allocates about one frame for a text that changes density: ASCII, then three-byte (review of 35496c9c8)", () => {
		const gc = runInNewContext("gc") as () => void;
		const value = JSON.stringify({ en: "a".repeat(524_288), zh: "源".repeat(524_288) });
		const frame: Message = {
			kind: "bound",
			holds: [{ hold: 0, granted: [], members: [{ member: 0, value }], failed: [] }],
		};
		const length = binaryCodec.encode(frame).byteLength;
		gc();
		const before = process.memoryUsage().arrayBuffers;
		for (let index = 0; index < 4; index++) binaryCodec.encode(frame);
		// Reserved at the density of its ASCII half, the three-byte half fell short again and again: 4.4 frames.
		expect((process.memoryUsage().arrayBuffers - before) / 4).toBeLessThan(1.6 * length);
	});

	it("allocates about one frame for several long two-byte texts in one message (review of 3b9a00775)", () => {
		const gc = runInNewContext("gc") as () => void;
		const value = JSON.stringify("é".repeat(65_536));
		const members = Array.from({ length: 4 }, (_, member) => ({ member, value }));
		const frame: Message = { kind: "bound", holds: [{ hold: 0, granted: [], members, failed: [] }] };
		const length = binaryCodec.encode(frame).byteLength;
		gc();
		const before = process.memoryUsage().arrayBuffers;
		for (let index = 0; index < 4; index++) binaryCodec.encode(frame);
		// Each text falling short on its own copied the frame so far again: 3.8 frames.
		expect((process.memoryUsage().arrayBuffers - before) / 4).toBeLessThan(1.6 * length);
	});

	it("allocates no more than the base for a state of 256 failed members with 1 KiB errors (review of 98a93c706)", () => {
		const gc = runInNewContext("gc") as () => void;
		const failed = Array.from({ length: 256 }, (_, member) => ({
			member,
			error: {
				kind: "plugin" as const,
				code: "ELOAD",
				message: `could not load member ${member}`,
				details: { reason: `failed to parse schema at ${"segment/".repeat(120)}${member}` },
			},
		}));
		const frame: Message = { kind: "state", holds: [{ hold: 1, members: [], retired: [], fresh: [], failed }] };
		const length = binaryCodec.encode(frame).byteLength;
		gc();
		const before = process.memoryUsage().arrayBuffers;
		for (let index = 0; index < 4; index++) binaryCodec.encode(frame);
		// Grown by exactly each error once sized, the frame so far was copied 256 times: 31 frames (the base 4.4; the
		// errors are not estimated, so a shortfall doubles).
		expect((process.memoryUsage().arrayBuffers - before) / 4).toBeLessThan(4.5 * length);
	});

	it("encodes a failure whose error is null or missing as the base did: the estimate reads no error (review of 46f7f5f2e)", () => {
		const state = (error: unknown, ops: string): Message => ({
			kind: "state",
			// Any JSON may come from a peer there (the schema's unknown), decoded by the text codec as it is.
			holds: [
				{
					hold: 1,
					members: ops === "" ? [] : [{ member: 1, ops }],
					retired: [],
					fresh: [],
					failed: [{ member: 0, error: error as never }],
				},
			],
		});
		const nullError = [6, 1, 1, 0, 4, 0, 29, ...new TextEncoder().encode('{"kind":"chord","error":null}')];
		expect([...binaryCodec.encode(state({ kind: "chord", error: null }, ""))]).toEqual(nullError);
		expect(binaryCodec.decode(binaryCodec.encode(state({ kind: "chord" }, "")))).toEqual(
			state({ kind: "chord" }, ""),
		);
		// Past the kept buffer too (a buffer of its own, estimated).
		const large = state({ kind: "chord", error: null }, JSON.stringify("x".repeat(20_000)));
		const decoded = binaryCodec.decode(binaryCodec.encode(large)) as Extract<Message, { kind: "state" }>;
		expect(decoded.holds[0]!.failed).toEqual([{ member: 0, error: { kind: "chord", error: null } }]);
	});

	it("refuses invalid UTF-8 in strings", () => {
		expect(() => binaryCodec.decode(new Uint8Array([1, 0, 1, 0xff]))).toThrow();
	});

	it("writes retry as its kind, hold and hops, loading as its kind and hold, and failed's retryIn as one more than it (0: absent)", () => {
		expect([...binaryCodec.encode({ kind: "retry", hold: 300, hops: 16 })]).toEqual([11, 0xac, 0x02, 16]);
		expect([...binaryCodec.encode({ kind: "loading", hold: 1 })]).toEqual([12, 1]);
		const cause = { kind: "broken", error: { kind: "chord", error: { code: "released", message: "" } } } as const;
		const absent = binaryCodec.encode({ kind: "failed", hold: 0, cause });
		const present = binaryCodec.encode({ kind: "failed", hold: 0, cause, retryIn: 0 });
		expect(absent.at(-1)).toBe(0);
		expect(present.at(-1)).toBe(1);
	});
});

describe("the binary codec's strings", () => {
	it("survive the buffer growing around them, at every offset near the initial size", () => {
		for (let length = 0; length < 400; length++) {
			// A long value of three-byte characters (filling what it reserved), then a short one that lands at every offset around the buffer's first growth.
			const members = [
				{ member: 0, value: jsonPart("€".repeat(length)) },
				{ member: 1, value: "1" },
			];
			const message: Message = { kind: "bound", holds: [{ hold: 1, granted: [], members, failed: [] }] };
			expect(plain(binaryCodec.decode(binaryCodec.encode(message)))).toEqual(message);
		}
	});
});

describe("the binary codec's medium strings", () => {
	/** A result message as bytes, built by hand: kind, call, payload flags, the part's doubled length, its UTF-8. */
	const expected = (text: string): number[] => {
		const bytes = new TextEncoder().encode(text);
		const prefix: number[] = [];
		for (let rest = bytes.byteLength * 2; ; rest = Math.floor(rest / 0x80)) {
			if (rest < 0x80) {
				prefix.push(rest);
				break;
			}
			prefix.push((rest % 0x80) | 0x80);
		}
		return [8, 0, 1, ...prefix, ...bytes];
	};

	it("are written behind their minimal length, at every length around a prefix's growth and the ASCII bound", () => {
		const lengths = [...Array.from({ length: 140 }, (_, index) => index), 4_094, 4_095];
		const texts = [
			...lengths.map((length) => "x".repeat(length)),
			// Below `LONG` (4,096 units) with the "é": from there a fixed five-byte prefix.
			...lengths.filter((length) => length < 4_095).map((length) => `${"x".repeat(length)}é`),
			...[2_729, 2_730, 2_731, 2_732, 4_095].map((length) => "€".repeat(length)),
			"\ud800 a lone surrogate",
		];
		for (const text of texts) {
			expect([...binaryCodec.encode({ kind: "result", call: 0, value: text })]).toEqual(expected(text));
		}
	});

	it("are encoded once, straight into the buffer, as a long one is: one encodeInto and no copy of their own", () => {
		// Counted, not timed (a ratio of timings failed under the gates' load, ERNDL-1412). Unit by unit (a loop over the
		// text) this was 3 times as long as a long string's; with an encoded copy 1.3 times.
		const { encode, encodeInto } = TextEncoder.prototype;
		const calls = { encode: 0, encodeInto: 0 };
		TextEncoder.prototype.encode = function (this: TextEncoder, input?: string) {
			calls.encode++;
			return encode.call(this, input);
		};
		TextEncoder.prototype.encodeInto = function (this: TextEncoder, source: string, destination: Uint8Array) {
			calls.encodeInto++;
			return encodeInto.call(this, source, destination);
		};
		try {
			const counted = (bytes: number) => {
				calls.encode = 0;
				calls.encodeInto = 0;
				binaryCodec.encode({ kind: "result", call: 0, value: "a".repeat(bytes) });
				return { ...calls };
			};
			expect([counted(4_095), counted(4_096)]).toEqual([
				{ encode: 0, encodeInto: 1 },
				{ encode: 0, encodeInto: 1 },
			]);
		} finally {
			TextEncoder.prototype.encode = encode;
			TextEncoder.prototype.encodeInto = encodeInto;
		}
	});
});

describe("the binary codec's long strings", () => {
	const texts = [
		["ASCII", "x".repeat(10_000)],
		["three-byte characters", "€".repeat(10_000)],
		["surrogate pairs", "😀".repeat(5_000)],
		["mixed, at the in-place threshold", `${"a".repeat(4_093)}😀€`],
		["a leading U+FEFF", `\uFEFF${"y".repeat(5_000)}`],
	];

	it.each(texts)("round-trip %s, encoded in place behind a padded length", (_, text) => {
		const message: Message = { kind: "result", call: 0, value: jsonPart(text) };
		const bytes = binaryCodec.encode(message);
		expect(plain(binaryCodec.decode(bytes))).toEqual(message);
		expect(bytes.buffer.byteLength - bytes.byteLength).toBeLessThanOrEqual(4096);
	});
});

describe("the binary codec's short strings", () => {
	it.each([0, 1, 41, 42, 43])("round-trip at %i three-byte characters, around the one-byte length", (length) => {
		const type = "€".repeat(length);
		const message: Message = {
			kind: "hold",
			hold: 0,
			type,
			version: 1,
			fingerprint: "0123456789abcdef",
			params: jsonPart(type),
			address: server,
		};
		expect(plain(binaryCodec.decode(binaryCodec.encode(message)))).toEqual(message);
	});
});
