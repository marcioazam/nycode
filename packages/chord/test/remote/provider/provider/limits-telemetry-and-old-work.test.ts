// Call limits, limits per part, telemetry and old work from another host at the provider.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, method, remote } from "../../../../src/contracts/index.ts";
import { defineFacet, type FacetHost } from "../../../../src/host/index.ts";
import { type Compression, memoryLinkPair, type PartLimits } from "../../../../src/link/index.ts";
import { DeflatedPart, jsonPart } from "../../../../src/link/internal.ts";
import { nodeCompression } from "../../../../src/node/compression.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import {
	EDITOR,
	forEachCodec,
	Notes,
	partValue,
	RawPeer,
	rawLinked,
	serveNotes,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { countInflated } from "../../../support/observation.ts";
import { addNote } from "../../../support/test-contracts.ts";
import { add, call, hold, notesHold, notesServer, wait } from "./provider-test-support.ts";

forEachCodec(() => {
	describe('the call limit (decision "Call windows only for untrusted links")', () => {
		/** The `calls` of the `hello` the server sent the raw peer. */
		const announced = (peer: RawPeer) => peer.received.find((message) => message.kind === "hello")!;

		it("announces the host's callWindow on a link it was not given as trusted, 10,000 by default", async () => {
			expect(announced((await notesServer()).peer)).toMatchObject({ calls: 10_000 });
			expect(announced((await notesServer({ kind: "owner" }, "child", { callWindow: 8 })).peer)).toMatchObject({
				calls: 8,
			});
		});

		it("announces no window on a trusted link (accept and connect)", async () => {
			for (const role of ["child", "parent"] as const) {
				const { peer } = await notesServer({ kind: "owner" }, role, { callWindow: 8, trusted: true });
				expect(announced(peer)).not.toHaveProperty("calls");
			}
		});

		it("closes a link whose peer sends more calls than this side announced", async () => {
			const { peer, errors } = await notesServer({ kind: "owner" }, "child", { callWindow: 8 });
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (let id = 0; id <= 8; id++) call(peer, id, 0, wait);
			await transported();
			expect(peer.closed).toBe(true);
			expect(errors).toMatchObject([{ kind: "protocol_error", error: { message: "call 8: more than 8 calls" } }]);
		});

		it("never closes a trusted link for running calls: 300 run where the window would be 8", async () => {
			const { peer, errors, probe } = await notesServer({ kind: "owner" }, "child", {
				callWindow: 8,
				trusted: true,
			});
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (let id = 0; id < 300; id++) call(peer, id, 0, wait);
			await transported();
			expect(peer.closed).toBe(false);
			expect(probe.waits).toHaveLength(300);
			expect(errors).toEqual([]);
		});

		it("frees a slot per reply, cancel and release", async () => {
			const { peer, errors } = await notesServer({ kind: "owner" }, "child", { callWindow: 8 });
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			for (let id = 0; id < 8; id++) call(peer, id, 0, wait);
			peer.send({ kind: "abort", call: 0 });
			call(peer, 8, 0, wait);
			peer.send({ kind: "release", hold: 0 });
			hold(peer, 1, Notes, { session: "S1" });
			await peer.next("bound");
			for (let id = 300; id < 308; id++) call(peer, id, 1, wait);
			await transported();
			expect(peer.closed).toBe(false);
			expect(errors).toEqual([]);
		});
	});
});

forEachCodec(() => {
	describe("limits per part at the provider", () => {
		/**
		 * A server serving `Notes` behind a raw consumer whose link has `limits`, compressing with `compression`; the raw
		 * peer is its child, or its parent (only a parent may send compressed arguments).
		 */
		async function limited(limits: PartLimits, compression?: Compression, role?: "child" | "parent") {
			return rawLinked((h) => void serveNotes(h), { limits, compression, role });
		}

		/** Deflated JSON of `{ text }` with `length` characters. */
		const deflatedText = (length: number) =>
			new DeflatedPart(nodeCompression.deflate(UTF8.encode(JSON.stringify({ text: "x".repeat(length) }))));

		it("fails a call whose argument part is past the wire limit with too_large/part; the link stays", async () => {
			const { peer } = await limited({ part: 100 });
			hold(peer, 0, Notes, { session: "S1" });
			await peer.next("bound");
			call(peer, 0, 0, add, { text: "x".repeat(200) });
			expect(await peer.next("error")).toMatchObject({
				call: 0,
				error: { kind: "chord", error: { code: "too_large", reason: "part" } },
			});
			call(peer, 1, 0, add, { text: "fits" });
			expect(partValue((await peer.next("result")).value!)).toBe(1);
			expect(peer.closed).toBe(false);
		});

		it("fails a hold whose params are past the limit broken too_large/part", async () => {
			const { peer } = await limited({ part: 30 });
			hold(peer, 0, Notes, { session: "s".repeat(40) });
			expect(await peer.next("failed")).toMatchObject({
				hold: 0,
				cause: { kind: "broken", error: { kind: "chord", error: { code: "too_large", reason: "part" } } },
			});
		});

		it("fails a call whose deflated argument inflates past the decoded limit, on both inflate paths", async () => {
			for (const compression of [nodeCompression, undefined]) {
				const { peer } = await limited({ decoded: 10_000 }, compression, "parent");
				hold(peer, 0, Notes, { session: "S1" });
				await peer.next("bound");
				peer.send({ kind: "call", call: 0, hold: 0, method: add, args: deflatedText(50_000) });
				expect(await peer.next("error")).toMatchObject({ error: { error: { code: "too_large" } } });
				call(peer, 1, 0, add, { text: "fits" });
				expect((await peer.next("result")).call).toBe(1);
			}
		});

		it("inflates a deflated argument within the hold's stamped decoded limit, a bomb included (both paths)", async () => {
			const output = countInflated();
			try {
				for (const compression of [nodeCompression, undefined]) {
					// The stamped limit is smaller than the link's own: it bounds the inflate.
					const { peer } = await limited({}, compression, "parent");
					peer.send({ ...notesHold(0), limit: 1000 });
					await peer.next("bound");
					const bomb = new DeflatedPart(
						nodeCompression.deflate(UTF8.encode(JSON.stringify("x".repeat(64 << 20)))),
					);
					peer.send({ kind: "call", call: 0, hold: 0, method: add, args: bomb });
					expect(await peer.next("error")).toMatchObject({ error: { error: { code: "too_large" } } });
					peer.send({ kind: "call", call: 1, hold: 0, method: add, args: deflatedText(500) });
					expect((await peer.next("result")).call).toBe(1);
				}
				// The asynchronous inflate stopped within a chunk of the stamped limit, never near the bomb's 64 MiB.
				expect(output.bytes).toBeLessThan(1024 * 1024);
			} finally {
				output.restore();
			}
		});

		it("checks a deflated argument's wire size before inflating it (both paths)", async () => {
			for (const compression of [nodeCompression, undefined]) {
				const { peer, errors } = await limited({ part: 18 }, compression, "parent");
				hold(peer, 0, Notes, { session: "S1" });
				await peer.next("bound");
				// Corrupt data past the wire limit: refused by its size, never inflated (no protocol error).
				peer.send({ kind: "call", call: 0, hold: 0, method: add, args: new DeflatedPart(new Uint8Array(20)) });
				expect(await peer.next("error")).toMatchObject({ error: { error: { code: "too_large" } } });
				expect(peer.closed).toBe(false);
				expect(errors).toEqual([]);
			}
		});

		it("inflates nothing for a call it ignores: an unknown hold (Q1), a refused one (both paths)", async () => {
			for (const compression of [nodeCompression, undefined]) {
				const { peer, errors } = await limited({}, compression, "parent");
				const corrupt = () => new DeflatedPart(new Uint8Array([255, 255, 255]));
				peer.send({ kind: "call", call: 0, hold: 9, method: add, args: corrupt() });
				peer.send({ ...notesHold(0), type: "app.kept" });
				await peer.next("failed");
				peer.send({ kind: "call", call: 1, hold: 0, method: 0, args: corrupt() });
				await transported();
				expect(peer.closed).toBe(false);
				expect(errors).toEqual([]);
			}
		});

		it("refuses compressed arguments from a child, and compressed params on any link: protocol errors", async () => {
			const child = await limited({});
			hold(child.peer, 0, Notes, { session: "S1" });
			await child.peer.next("bound");
			child.peer.send({ kind: "call", call: 0, hold: 0, method: add, args: deflatedText(10) });
			await transported();
			expect(child.peer.closed).toBe(true);
			expect(child.errors).toMatchObject([{ kind: "protocol_error" }]);
			const parent = await limited({}, undefined, "parent");
			parent.peer.send({ ...notesHold(0), params: new DeflatedPart(nodeCompression.deflate(UTF8.encode("{}"))) });
			await transported();
			expect(parent.peer.closed).toBe(true);
			expect(parent.errors).toMatchObject([{ kind: "protocol_error" }]);
		});

		it("honours a stamped decoded limit only on a parent link: a child's is ignored (race 12)", async () => {
			const { peer } = await limited({});
			peer.send({ ...notesHold(0), limit: 10 });
			await peer.next("bound");
			call(peer, 0, 0, add, { text: "longer than ten bytes" });
			expect((await peer.next("result")).call).toBe(0);
		});
	});
});

/** A hold of `Notes` for S1 as a message. */
const UTF8 = new TextEncoder();

describe("telemetry at the provider (slice 9)", () => {
	/** A server recording to `telemetry`, serving `Notes`, and a raw consumer holding S1 (bound). */
	async function traced() {
		const telemetry = new InMemoryTelemetryContext();
		const { peer, server } = await rawLinked((h) => void serveNotes(h), { telemetry });
		hold(peer, 0, Notes, { session: "S1" });
		await peer.next("bound");
		return { telemetry, peer, server };
	}

	it("runs a call's method under its carrier, extracted with the host's adapter; an absent or unknown one is a root", async () => {
		const { telemetry, peer } = await traced();
		const carrier = await telemetry.startSpan({ name: "caller" }, (span) => telemetry.inject(span));
		const { add: addIndex } = EDITOR.methods as { add: number };
		peer.send({ kind: "call", call: 0, hold: 0, method: addIndex, args: jsonPart({ text: "a" }), trace: carrier });
		await peer.next("result");
		call(peer, 1, 0, addIndex, { text: "b" });
		await peer.next("result");
		peer.send({ kind: "call", call: 2, hold: 0, method: addIndex, args: jsonPart({ text: "c" }), trace: { x: "y" } });
		await peer.next("result");
		const spans = telemetry.getSpans();
		const caller = spans.find(({ name }) => name === "caller")!;
		const methods = spans.filter(
			({ name, attributes }) => name === "chord.method" && attributes.type === "app.notes",
		);
		expect(methods.map(({ parentId }) => parentId)).toEqual([caller.id, null, null]);
		expect(methods[0]!.attributes).toEqual({
			"chord.host": "server",
			type: "app.notes",
			member: "add",
			object: "app.notes(S1)",
			"principal.kind": "owner",
			"chord.principal": '{"kind":"owner"}',
			outcome: "ok",
		});
	});

	it("counts holds placed here up and down, its own state messages, and the bytes of its link", async () => {
		const { telemetry, peer, server } = await traced();
		await addNote(server, "S1", "a");
		await peer.next("state");
		peer.send({ kind: "release", hold: 0 });
		await transported();
		const sums: Record<string, number> = {};
		for (const { name, value } of telemetry.getMetrics()) sums[name] = (sums[name] ?? 0) + value;
		expect(sums["chord.holds.active"]).toBe(0);
		expect(
			telemetry
				.getMetrics()
				.filter(({ name }) => name === "chord.holds.active")
				.map(({ value }) => value),
		).toEqual([1, -1]);
		expect(sums["chord.link.state_messages"]).toBe(1);
		expect(sums["chord.links.open"]).toBe(1);
		const bytes = telemetry.getMetrics().filter(({ name }) => name === "chord.link.bytes");
		expect(new Set(bytes.map(({ attributes }) => attributes.direction))).toEqual(new Set(["sent", "received"]));
	});

	it("records how long state waited for a slot of the window", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const { server } = await rawLinked((h) => void serveNotes(h), { telemetry });
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const slow = new RawPeer(b, { ack: false });
		hold(slow, 0, Notes, { session: "S1" });
		await slow.next("bound");
		await addNote(server, "S1", "a");
		await slow.next("state");
		// The window (two messages) is full: the next change waits for an ack.
		await addNote(server, "S1", "b");
		expect(telemetry.getMetrics().filter(({ name }) => name === "chord.backpressure.wait")).toHaveLength(0);
		slow.ack();
		await slow.next("state");
		expect(telemetry.getMetrics().filter(({ name }) => name === "chord.backpressure.wait")).toHaveLength(1);
	});
});

describe('old work from another host (decision "Reload restarts every affected object", `call.old`)', () => {
	/** A remote type whose `slow` waits for `gate` (the call a restart drains) and whose `ping` answers its code. */
	const Coded = remote("app.coded", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: {},
		methods: { slow: method(undefined, int()), ping: method(undefined, int()) },
	});
	const CODED = wireNames(Coded);

	/** Serves `Coded` as code `code`, `slow` first awaiting `gate`. */
	const serveCoded = (h: FacetHost<TestPrincipal>, code: number, gate?: Promise<void>) =>
		h.serve(Coded, () => ({
			slow: async () => {
				await gate;
				return code;
			},
			ping: async () => code,
		}));

	/**
	 * Holds `Coded` on a server restarting it while its call `slow` drains, then sends `ping` (marked old when `old`) on
	 * a link trusted when `trusted`: resolves with the code that answered it and whether that came before the drain.
	 */
	async function pingDuringDrain(old: boolean, trusted: boolean) {
		const gate = Promise.withResolvers<void>();
		const { server, peer } = await rawLinked((h) => serveCoded(h, 1, gate.promise), { trusted });
		await peer.next("hello");
		hold(peer, 0, Coded, {});
		await peer.next("bound");
		call(peer, 0, 0, CODED.methods.slow!);
		await transported();
		await server.reload([{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => serveCoded(h, 2)) }], context);
		peer.send({
			kind: "call",
			call: 1,
			hold: 0,
			method: CODED.methods.ping!,
			...(old ? { old: true as const } : {}),
		});
		await transported();
		const early = peer.received.some((message) => message.kind === "result" && message.call === 1);
		gate.resolve();
		const first = await peer.next("result");
		const result = first.call === 1 ? first : await peer.next("result");
		await server.close(context);
		return { code: partValue(result.value!), early };
	}

	it("runs a marked call from a trusted link on the open old attempt: answered by the old code, before the drain", async () => {
		expect(await pingDuringDrain(true, true)).toEqual({ code: 1, early: true });
	});

	it("ignores the mark from a link that is not trusted: the call is new work and waits for the new code", async () => {
		expect(await pingDuringDrain(true, false)).toEqual({ code: 2, early: false });
	});

	it("runs an unmarked call from a trusted link as new work", async () => {
		expect(await pingDuringDrain(false, true)).toEqual({ code: 2, early: false });
	});
});
