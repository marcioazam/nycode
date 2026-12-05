import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import {
	binaryCodec,
	checkMessage,
	DeflatedPart,
	describeMessage,
	jsonPart,
	type Message,
	parsePart,
	parsePayload,
	payloadPart,
	textCodec,
} from "../../../src/link/internal.ts";
import { forEachCodec, testCodec } from "../../support/links.ts";
import { error, incarnation, plain, server } from "./message-fixtures.ts";

/** One message of every kind, with the optional fields both present and absent; parts are JSON text. */
const EVERY_KIND: Message[] = [
	{ kind: "hello", protocol: 1, incarnation, calls: 256 },
	// No call window: a trusted link's (decision "Call windows only for untrusted links").
	{ kind: "hello", protocol: 1, incarnation },
	{
		kind: "hold",
		hold: 300,
		type: "app.notes",
		version: 2,
		fingerprint: "0123456789abcdef",
		params: '{"id":1}',
		address: server,
	},
	{
		kind: "hold",
		hold: 1,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: '{"session":"S1"}',
		address: { kind: "session", params: { id: "S1" } },
		principal: { kind: "guest" },
		incarnation,
	},
	{
		kind: "hold",
		hold: 2,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		incarnation,
	},
	// A hold naming the followed members its consumer follows, alone and after other optional fields (ERNDL-1242).
	{
		kind: "hold",
		hold: 3,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		follows: { members: [0, 2], n: 1 },
	},
	{
		kind: "hold",
		hold: 4,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		incarnation,
		limit: 9,
		follows: { members: [1], n: 300 },
	},
	// A relay's re-hold of a hold that had its first bound (ERNDL-1477), alone and after the other optional fields.
	{
		kind: "hold",
		hold: 5,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		rebind: true,
	},
	{
		kind: "hold",
		hold: 6,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		incarnation,
		limit: 9,
		follows: { members: [1], n: 300 },
		rebind: true,
	},
	{ kind: "follow", hold: 3, members: [0, 1], n: 2 },
	{ kind: "follow", hold: 3, members: [], n: 3 },
	{ kind: "release", hold: 0 },
	{ kind: "call", call: 3, hold: 0, method: 1, args: '{"text":"x"}' },
	{ kind: "call", call: 4, hold: 0, method: 0 },
	{ kind: "abort", call: 3 },
	{
		kind: "bound",
		holds: [{ hold: 0, granted: [1], members: [{ member: 0, value: '[1,"a"]' }], failed: [{ member: 1, error }] }],
	},
	{
		kind: "bound",
		holds: [
			{ hold: 0, granted: [], members: [], failed: [] },
			{ hold: 5, granted: [2], members: [{ member: 1, value: "null" }], failed: [] },
			// The follow set the provider applied before the snapshot (ERNDL-1242): with and without failures.
			{ hold: 6, granted: [], members: [{ member: 0, value: "1" }], failed: [], follows: 4 },
			{ hold: 7, granted: [], members: [], failed: [{ member: 1, error }], follows: 200 },
		],
	},
	{
		kind: "state",
		holds: [
			{ hold: 0, members: [{ member: 2, ops: '[["s",["n"],1]]' }], failed: [], retired: [], fresh: [] },
			{ hold: 1, members: [], failed: [{ member: 0, error }], retired: [], fresh: [] },
			// Retired members (decision "One retirement mechanism"), alone and with a failure.
			{ hold: 2, members: [{ member: 1, ops: '[["r",{}]]' }], failed: [], retired: [1, 3], fresh: [] },
			{ hold: 3, members: [], failed: [{ member: 0, error }], retired: [2], fresh: [] },
			// Fresh starts of followed members with their follow sets' numbers (ERNDL-1242): alone, with a failure, beside
			// a retirement.
			{
				hold: 4,
				members: [{ member: 1, ops: '[["r",[]]]' }],
				failed: [],
				retired: [],
				fresh: [{ member: 1, n: 1 }],
			},
			{ hold: 5, members: [], failed: [{ member: 0, error }], retired: [], fresh: [{ member: 0, n: 130 }] },
			{
				hold: 6,
				members: [{ member: 1, ops: '[["r",{}]]' }],
				failed: [],
				retired: [1],
				fresh: [{ member: 1, n: 2 }],
			},
		],
	},
	{
		kind: "failed",
		hold: 0,
		cause: { kind: "transient", error: { kind: "chord", error: { code: "unavailable", message: "m" } } },
	},
	{
		kind: "failed",
		hold: 0,
		cause: { kind: "broken", error: { kind: "chord", error: { code: "unavailable", message: "m" } } },
	},
	{
		kind: "failed",
		hold: 0,
		cause: { kind: "transient", error: { kind: "chord", error: { code: "unavailable", message: "m" } } },
		retryIn: 0,
	},
	// Not the object's fault (dependency model §2): no backoff window, an event wakes it.
	{
		kind: "failed",
		hold: 0,
		cause: { kind: "waiting", error: { kind: "chord", error: { code: "contract_mismatch", message: "m" } } },
	},
	// An admission refused the caller (slice 14 §2.4): no backoff window, the decision wakes it.
	{
		kind: "failed",
		hold: 0,
		cause: { kind: "denied", error: { kind: "chord", error: { code: "forbidden", message: "no access" } } },
	},
	// The wire error format in `failed` and `gone`: a plugin's error travels too.
	{ kind: "failed", hold: 0, cause: { kind: "broken", error: { kind: "plugin", code: "config", message: "m" } } },
	{ kind: "gone", hold: 1, error: { kind: "plugin", code: "config", message: "m", details: { at: 1 } } },
	{
		kind: "failed",
		hold: 9,
		cause: { kind: "transient", error: { kind: "chord", error: { code: "unavailable", message: "m" } } },
		retryIn: 60_000,
	},
	// With its hop budget (audit A5): the first host's, and the last one passed on.
	{ kind: "retry", hold: 300, hops: 16 },
	{ kind: "retry", hold: 300, hops: 1 },
	{ kind: "loading", hold: 300 },
	{ kind: "result", call: 3, value: '{"n":1}' },
	{ kind: "result", call: 3 },
	{ kind: "error", call: 3, error: { kind: "plugin", code: "c", message: "m", details: [1] } },
	{ kind: "gone", hold: 0, error: { kind: "chord", error: { code: "released", message: "m" } } },
	{ kind: "ack" },
	{ kind: "ack", origin: 1 },
	// Event acks (decision "Events: fire-and-forget members"): the event messages consumed, never a state ack.
	{ kind: "ack", events: 1 },
	{ kind: "ack", origin: 300, events: 4000 },
	{ kind: "closed", origin: 300 },
	// Events: `at` a whole `Date.now()`, several holds and members in one message, and none (a relay's filtered one).
	{
		kind: "event",
		events: [
			{ hold: 0, member: 0, at: 1_762_819_200_123, value: '{"t":1,"y":0.5}' },
			{ hold: 300, member: 2, at: 0, value: "null" },
		],
	},
	{ kind: "event", origin: 7, events: [] },
	{
		kind: "hold",
		origin: 2,
		hold: 0,
		type: "t",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
	},
	{ kind: "release", origin: 2, hold: 3 },
	{ kind: "call", origin: 2, call: 1, hold: 3, method: 0, args: "[1]" },
	{ kind: "abort", origin: 2, call: 1 },
	{ kind: "retry", origin: 2, hold: 3, hops: 16 },
	{ kind: "bound", origin: 2, holds: [{ hold: 3, granted: [], members: [], failed: [] }] },
	{ kind: "state", origin: 2, holds: [] },
	{
		kind: "failed",
		origin: 2,
		hold: 3,
		cause: { kind: "broken", error: { kind: "chord", error: { code: "unavailable", message: "m" } } },
	},
	{ kind: "loading", origin: 2, hold: 3 },
	{ kind: "result", origin: 2, call: 1 },
	{ kind: "error", origin: 2, call: 1, error: { kind: "plugin", code: "c", message: "m" } },
	{ kind: "gone", origin: 2, hold: 3, error: { kind: "chord", error: { code: "released", message: "m" } } },
	{
		kind: "hold",
		hold: 3,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		chain: [incarnation, incarnation],
		limit: 65_536,
	},
	{
		kind: "hold",
		hold: 4,
		type: "t",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		limit: 0,
	},
	{ kind: "revoke", revocation: { grant: "g1" } },
	{ kind: "ping" },
	{ kind: "pong" },
	// Trace carriers (R5, slice 9) on a hold and a call, with and without an origin, arguments and other fields.
	{
		kind: "hold",
		hold: 5,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		trace: { "nycode-memory-span": "1", "nycode-memory-trace": "s:1" },
	},
	{
		kind: "hold",
		origin: 3,
		hold: 6,
		type: "app.notes",
		version: 1,
		fingerprint: "0123456789abcdef",
		params: "{}",
		address: server,
		limit: 10,
		trace: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" },
	},
	{ kind: "call", call: 7, hold: 0, method: 1, args: '{"text":"x"}', trace: { a: "b" } },
	{ kind: "call", origin: 2, call: 8, hold: 3, method: 0, trace: {} },
	{ kind: "call", call: 9, hold: 0, method: 1, args: '{"text":"x"}', old: true },
	{ kind: "call", origin: 2, call: 10, hold: 3, method: 0, trace: { a: "b" }, old: true },
];

/** A carrier at the bounds: 8 keys, keys and values of 256 characters. */
const LARGEST_CARRIER = Object.fromEntries(
	Array.from({ length: 8 }, (_, index) => [`${index}`.padEnd(256, "k"), "v".repeat(256)]),
);

forEachCodec(() => {
	describe("messages", () => {
		it.each(EVERY_KIND)("round-trip %j and pass the message schema", (message) => {
			const codec = testCodec();
			const decoded = checkMessage(codec.decode(codec.encode(message)), context);
			expect(plain(decoded)).toEqual(message);
		});

		it("round-trip deflated parts in every part's place, still deflated (a relay forwards them so)", () => {
			const codec = testCodec();
			const deflated = () => new DeflatedPart(new Uint8Array([0, 1, 2, 255]));
			const messages: Message[] = [
				{
					kind: "hold",
					hold: 0,
					type: "t",
					version: 1,
					fingerprint: "0123456789abcdef",
					params: deflated(),
					address: server,
				},
				{ kind: "call", call: 0, hold: 0, method: 0, args: deflated() },
				{ kind: "result", call: 0, value: deflated(), segments: [new Uint8Array([7])] },
				{
					kind: "bound",
					holds: [{ hold: 0, granted: [], members: [{ member: 0, value: deflated() }], failed: [] }],
				},
				{
					kind: "state",
					holds: [{ hold: 0, members: [{ member: 0, ops: deflated() }], failed: [], retired: [], fresh: [] }],
				},
				{ kind: "event", origin: 2, events: [{ hold: 0, member: 1, at: 5, value: deflated() }] },
			];
			for (const message of messages) {
				const decoded = checkMessage(codec.decode(codec.encode(message)), context);
				expect(decoded).toEqual(message);
			}
		});

		it("round-trip parts received as bytes (a relay forwards them as they came)", () => {
			const codec = testCodec();
			const message: Message = { kind: "result", call: 0, value: new TextEncoder().encode('{"n":1}') };
			expect(plain(codec.decode(codec.encode(message)))).toEqual({ kind: "result", call: 0, value: '{"n":1}' });
		});

		it("carry byte segments beside a payload, as views of the message", () => {
			const codec = testCodec();
			const data = new Uint8Array(1024).fill(7);
			const thumbs = [new Uint8Array([1, 2]), new Uint8Array([3])];
			const { json, segments } = payloadPart({ name: "a", data, thumbs }, true);
			const message: Message = {
				kind: "call",
				call: 0,
				hold: 0,
				method: 0,
				args: json,
				...(segments === undefined ? {} : { segments }),
			};
			const bytes = codec.encode(message);
			const decoded = codec.decode(bytes) as Extract<Message, { kind: "call" }>;
			expect(decoded.segments).toHaveLength(3);
			expect(decoded.segments![0]!.buffer).toBe(bytes.buffer);
			const args = parsePayload(decoded.args as Uint8Array, decoded.segments) as {
				data: Uint8Array;
				thumbs: Uint8Array[];
			};
			expect(args.data).toEqual(data);
			expect(args.data.buffer).toBe(bytes.buffer);
			expect(args.thumbs).toEqual(thumbs);
			// The segments travel raw: the message is barely larger than the bytes it carries.
			expect(bytes.byteLength).toBeLessThan(1024 + 3 + 100);
		});

		it("refuse an empty message, an unknown kind and trailing bytes", () => {
			const codec = testCodec();
			const release = codec.encode({ kind: "release", hold: 1 });
			const trailing = new Uint8Array([...release, ...(codec === binaryCodec ? [0] : [0x20, 0x31])]);
			expect(() => codec.decode(new Uint8Array())).toThrow();
			expect(() =>
				codec.decode(codec === binaryCodec ? new Uint8Array([31]) : new TextEncoder().encode('["?"]')),
			).toThrow("unknown kind");
			expect(() => codec.decode(trailing)).toThrow();
		});

		it("refuse an origin on a kind without one, an origin 0, and a closed without one (the message schema)", () => {
			const codec = testCodec();
			const check = (message: unknown) => () =>
				checkMessage(codec.decode(codec.encode(message as Message)), context);
			expect(check({ kind: "ping", origin: 1 })).toThrow("message schema");
			expect(check({ kind: "ack", origin: 0 })).toThrow("message schema");
			const closed = codec === binaryCodec ? new Uint8Array([14]) : new TextEncoder().encode('["C"]');
			expect(() => checkMessage(codec.decode(closed), context)).toThrow("message schema");
		});

		it("carry a trace carrier up to its bounds; past them, of another shape or on another kind, the schema refuses it", () => {
			const codec = testCodec();
			const check = (message: unknown) => () =>
				checkMessage(codec.decode(codec.encode(message as Message)), context);
			const call = { kind: "call", call: 0, hold: 0, method: 0 } as const;
			expect(check({ ...call, trace: LARGEST_CARRIER })()).toEqual({ ...call, trace: LARGEST_CARRIER });
			expect(check({ ...call, trace: { ...LARGEST_CARRIER, nine: "x" } })).toThrow("message schema");
			expect(check({ ...call, trace: { ["k".repeat(257)]: "v" } })).toThrow("message schema");
			expect(check({ ...call, trace: { k: "v".repeat(257) } })).toThrow("message schema");
			expect(check({ ...call, trace: { k: 1 } })).toThrow("message schema");
			expect(check({ ...call, trace: ["k"] })).toThrow("message schema");
			// Printable ASCII only (review M2): no control character, no space in a key; a value may hold one (W3C's
			// `tracestate`).
			expect(check({ ...call, trace: { k: "a\u001b[2J" } })).toThrow("message schema");
			expect(check({ ...call, trace: { "k\u0007": "v" } })).toThrow("message schema");
			expect(check({ ...call, trace: { "a b": "v" } })).toThrow("message schema");
			expect(check({ ...call, trace: { k: "é" } })).toThrow("message schema");
			expect(check({ ...call, trace: { k: "a=1, b=2" } })()).toEqual({ ...call, trace: { k: "a=1, b=2" } });
			// The codecs write it only on a hold or a call; a decoder's forgery fails the schema.
			expect(() => checkMessage({ kind: "abort", call: 0, trace: { k: "v" } }, context)).toThrow("message schema");
		});

		it("carry a trace carrier beside a call's byte segments", () => {
			const codec = testCodec();
			const { json, segments } = payloadPart({ data: new Uint8Array([1, 2, 3]) }, true);
			const message: Message = {
				kind: "call",
				call: 0,
				hold: 0,
				method: 0,
				args: json,
				...(segments === undefined ? {} : { segments }),
				trace: { a: "b" },
			};
			const decoded = codec.decode(codec.encode(message)) as Extract<Message, { kind: "call" }>;
			expect(decoded.trace).toEqual({ a: "b" });
			expect(decoded.segments).toEqual(segments);
		});

		it("refuse a type or host kind past 256 characters (review M1: a relay records them unparsed)", () => {
			const codec = testCodec();
			const check = (message: unknown) => () =>
				checkMessage(codec.decode(codec.encode(message as Message)), context);
			const hold = {
				kind: "hold",
				hold: 0,
				type: "t".repeat(256),
				version: 1,
				fingerprint: "0123456789abcdef",
				params: "{}",
				address: { kind: "k".repeat(256), params: {} },
			};
			expect(check(hold)).not.toThrow();
			expect(check({ ...hold, type: "t".repeat(257) })).toThrow("message schema");
			expect(check({ ...hold, address: { kind: "k".repeat(257), params: {} } })).toThrow("message schema");
		});

		it("keep a leading U+FEFF in strings and parts (it is data, not a byte order mark)", () => {
			const codec = testCodec();
			const message: Message = {
				kind: "hold",
				hold: 0,
				type: "\uFEFFthing",
				version: 1,
				fingerprint: "0123456789abcdef",
				params: jsonPart({ "\uFEFFkey": "\uFEFFvalue" }),
				address: server,
			};
			const decoded = codec.decode(codec.encode(message)) as Extract<Message, { kind: "hold" }>;
			expect(plain(decoded)).toEqual(message);
			expect(parsePart(decoded.params as string | Uint8Array)).toEqual({ "\uFEFFkey": "\uFEFFvalue" });
			const result: Message = { kind: "result", call: 0, value: jsonPart("\uFEFF") };
			expect(plain(codec.decode(codec.encode(result)))).toEqual(result);
		});

		it("leave the envelope to the message schema: a misshapen error passes the codec and fails the schema", () => {
			const codec = testCodec();
			const decoded = codec.decode(codec.encode({ kind: "error", call: 0, error: { kind: "nope" } } as never));
			expect(() => checkMessage(decoded, context)).toThrow("message: fails the message schema");
			expect(() => checkMessage({ kind: "release", hold: -1 }, context)).toThrow(
				"message: fails the message schema",
			);
		});
	});
});

describe("the text codec", () => {
	const text = (message: Message) => new TextDecoder().decode(textCodec.encode(message));

	it("writes one JSON tuple per message with short tags and positional fields, parts spliced in", () => {
		expect(text({ kind: "release", hold: 3 })).toBe('["R",3]');
		expect(text({ kind: "call", call: 1, hold: 0, method: 2 })).toBe('["c",1,0,2]');
		const members = [{ member: 0, value: "5" }];
		expect(text({ kind: "bound", holds: [{ hold: 0, granted: [1, 3], members, failed: [] }] })).toBe(
			'["b",[[0,[1,3],[[0,[0,5]]]]]]',
		);
		expect(text({ kind: "retry", hold: 2, hops: 16 })).toBe('["T",2,16]');
		expect(text({ kind: "loading", hold: 2 })).toBe('["l",2]');
		const cause = {
			kind: "transient",
			error: { kind: "chord", error: { code: "unavailable", message: "m" } },
		} as const;
		expect(text({ kind: "failed", hold: 2, cause })).toBe(
			'["f",2,"t",{"kind":"chord","error":{"code":"unavailable","message":"m"}}]',
		);
		expect(text({ kind: "failed", hold: 2, cause, retryIn: 750 })).toBe(
			'["f",2,"t",{"kind":"chord","error":{"code":"unavailable","message":"m"}},750]',
		);
		expect(text({ kind: "failed", hold: 2, cause: { ...cause, kind: "waiting" } })).toBe(
			'["f",2,"w",{"kind":"chord","error":{"code":"unavailable","message":"m"}}]',
		);
		expect(text({ kind: "failed", hold: 2, cause: { ...cause, kind: "denied" } })).toBe(
			'["f",2,"d",{"kind":"chord","error":{"code":"unavailable","message":"m"}}]',
		);
		expect(() => textCodec.decode(new TextEncoder().encode('["f",2,"x",{}]'))).toThrow("an unknown failure kind");
		expect(text({ kind: "ack" })).toBe('["a"]');
		expect(text({ kind: "ack", events: 2 })).toBe('["a",2]');
		expect(text({ kind: "event", events: [{ hold: 1, member: 0, at: 9, value: '{"y":1}' }] })).toBe(
			'["E",[[1,0,9,[0,{"y":1}]]]]',
		);
		// An origin wraps the message's own tuple.
		expect(text({ kind: "release", origin: 4, hold: 3 })).toBe('["@",4,["R",3]]');
		expect(text({ kind: "closed", origin: 4 })).toBe('["@",4,["C"]]');
	});

	it("tags every part with its codec, [0, json] or [1, base64] for a deflated one, so no value is reserved", () => {
		const message: Message = { kind: "result", call: 1, value: new DeflatedPart(new Uint8Array([1, 2, 3])) };
		expect(text(message)).toBe('["r",1,[1,"AQID"]]');
		expect(textCodec.decode(textCodec.encode(message))).toEqual(message);
		// A value of any shape is data, the one-key `$deflated` object the first builder reserved included.
		const shaped: Message = { kind: "result", call: 1, value: '{"$deflated":"AQID"}' };
		expect(text(shaped)).toBe('["r",1,[0,{"$deflated":"AQID"}]]');
		expect(textCodec.decode(textCodec.encode(shaped))).toEqual(shaped);
		expect(text({ kind: "revoke", revocation: { grant: "g" } })).toBe('["V",{"grant":"g"}]');
	});

	it("refuses a part that is no [codec, payload] pair, or of an unknown codec", () => {
		const decode = (tuple: string) => textCodec.decode(new TextEncoder().encode(tuple));
		expect(() => decode('["r",1,{"n":1}]')).toThrow("no [codec, payload] pair");
		expect(() => decode('["r",1,[2,"AQID"]]')).toThrow("unknown codec");
		expect(() => decode('["r",1,[1,5]]')).toThrow("unknown codec");
	});

	it("carries a binary link's deflated part over a text hop and back unchanged (a relay between codecs)", () => {
		const part = new DeflatedPart(new Uint8Array([9, 8, 7]));
		const message: Message = {
			kind: "state",
			holds: [{ hold: 0, members: [{ member: 0, ops: part }], failed: [], retired: [], fresh: [] }],
		};
		const overText = textCodec.decode(textCodec.encode(binaryCodec.decode(binaryCodec.encode(message))));
		expect(binaryCodec.decode(binaryCodec.encode(overText))).toEqual(message);
	});

	it("leaves out a hold's absent optional fields at the end, null in the middle", () => {
		const hold = {
			kind: "hold",
			hold: 0,
			type: "t",
			version: 1,
			fingerprint: "0123456789abcdef",
			params: "{}",
			address: server,
		} as const;
		const head = '["H",0,"t",1,"0123456789abcdef",[0,{}],["server",{}]';
		expect(text(hold)).toBe(`${head}]`);
		expect(text({ ...hold, incarnation })).toBe(`${head},null,"${incarnation}"]`);
		expect(text({ ...hold, limit: 5 })).toBe(`${head},null,null,null,5]`);
		expect(text({ ...hold, trace: { a: "b" } })).toBe(`${head},null,null,null,null,{"a":"b"}]`);
	});

	it("writes a call's trace carrier last, its payload's fields positional then (null when absent)", () => {
		const call = { kind: "call", call: 0, hold: 1, method: 2 } as const;
		expect(text({ ...call, trace: { a: "b" } })).toBe('["c",0,1,2,null,null,{"a":"b"}]');
		expect(text({ ...call, args: "[1]", trace: { a: "b" } })).toBe('["c",0,1,2,[0,[1]],null,{"a":"b"}]');
		expect(text({ ...call, args: "[1]" })).toBe('["c",0,1,2,[0,[1]]]');
	});

	it("writes a call's old-work flag after its carrier (null when absent), its payload's fields positional then", () => {
		const call = { kind: "call", call: 0, hold: 1, method: 2 } as const;
		expect(text({ ...call, old: true })).toBe('["c",0,1,2,null,null,null,true]');
		expect(text({ ...call, args: "[1]", trace: { a: "b" }, old: true })).toBe(
			'["c",0,1,2,[0,[1]],null,{"a":"b"},true]',
		);
	});

	it("leaves the old-work flag's value to the message schema: only true passes", () => {
		const decoded = textCodec.decode(new TextEncoder().encode('["c",0,1,2,null,null,null,1]'));
		expect(() => checkMessage(decoded, context)).toThrow("message schema");
	});

	it("puts byte segments after the tuple and a newline, their lengths the tuple's last field", () => {
		const bytes = textCodec.encode({
			kind: "result",
			call: 0,
			value: '{"$bytes":0}',
			segments: [new Uint8Array([1, 2])],
		});
		expect([...bytes]).toEqual([...new TextEncoder().encode('["r",0,[0,{"$bytes":0}],[2]]\n'), 1, 2]);
	});

	it("refuses a tuple of the wrong arity and segments without a payload carrying them", () => {
		expect(() => textCodec.decode(new TextEncoder().encode('["R",1,2]'))).toThrow('a "R" message with 2 fields');
		expect(() => textCodec.decode(new TextEncoder().encode('["s",[[0,[],[],[],[],9]]]'))).toThrow(
			"a state entry with 6 fields",
		);
		expect(() => textCodec.decode(new TextEncoder().encode('["s",[[0]]]'))).toThrow("a state entry with 1 fields");
		expect(() => textCodec.decode(new Uint8Array([...new TextEncoder().encode('["R",1]\n'), 1]))).toThrow(
			"byte segments without a payload",
		);
		expect(() => textCodec.decode(new TextEncoder().encode('["@",1,["@",2,["a"]]]'))).toThrow("wraps one message");
		expect(() => textCodec.decode(new TextEncoder().encode('["@",1]'))).toThrow("wraps one message");
	});

	it("refuses a hold without its address: every hold names one", () => {
		const decode = (tuple: string) => textCodec.decode(new TextEncoder().encode(tuple));
		expect(() => decode('["H",0,"t",1,"0123456789abcdef",[0,{}]]')).toThrow('a "H" message with 5 fields');
		expect(() => decode('["H",0,"t",1,"0123456789abcdef",[0,{}],null]')).toThrow("expected a list");
		expect(() => decode('["H",0,"t",1,"0123456789abcdef",[0,{}],["server"]]')).toThrow("an address is a pair");
		const hold = { kind: "hold", hold: 0, type: "t", version: 1, fingerprint: "0123456789abcdef", params: "{}" };
		expect(() => checkMessage(hold, context)).toThrow("message schema");
	});

	it("refuses a retry without its hop budget, or with one outside 1..16 (audit A5)", () => {
		const decode = (tuple: string) => textCodec.decode(new TextEncoder().encode(tuple));
		expect(() => decode('["T",2]')).toThrow('a "T" message with 1 fields');
		for (const hops of [0, 17]) {
			expect(() => checkMessage({ kind: "retry", hold: 2, hops }, context)).toThrow("message schema");
		}
	});
});

describe("describeMessage", () => {
	it("prints a message in the text tuple form", () => {
		expect(describeMessage({ kind: "abort", call: 7 })).toBe('["x",7]');
		expect(describeMessage({ kind: "result", call: 0, value: '{"$bytes":0}', segments: [new Uint8Array(3)] })).toBe(
			'["r",0,[0,{"$bytes":0}],[3]]',
		);
	});
});

describe("a codec mismatch", () => {
	it("decodes the other codec's hello as no message of its own", () => {
		const hello: Message = { kind: "hello", protocol: 1, incarnation, calls: 256 };
		expect(() => binaryCodec.decode(textCodec.encode(hello))).toThrow();
		expect(() => textCodec.decode(binaryCodec.encode(hello))).toThrow();
	});
});
