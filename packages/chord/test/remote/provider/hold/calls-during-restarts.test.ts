// Calls over a link while a restart waits and calls in flight across a loading unbind (direct and through a relay).

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, int, keyed, local, method, obj, remote, str } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { allow, createHost, defineFacet, type FacetHost, type Self } from "../../../../src/host/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import type { Message } from "../../../../src/link/internal.ts";
import { constant } from "../../../../src/state/index.ts";
import { failLive, Server, Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	linked,
	partValue,
	RawPeer,
	relayed,
	statesOf,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { expectCollected, instancesOf, rejection } from "../../../support/observation.ts";
import { hold } from "./hold-test-support.ts";

describe('calls over a link while a restart waits (decision "Reload restarts every affected object")', () => {
	/** A provider on the server: its name, its keys (`entries`) and `set`, which writes key `x`. */
	const Provider = local("app.gate-provider", {
		version: 1,
		params: {},
		members: { name: str(), entries: keyed(obj({ n: int() })), set: method(int()) },
	});
	const ENTRIES = { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }), keyed: true } as const;
	const Entries = defineDocument("entries", ENTRIES);
	const PersistedEntries = defineDocument("entries", { ...ENTRIES, persist: true, checkpointWhen: () => false });
	/** A local type whose native opens once `opened` resolves. */
	const Slow = local("app.gate-slow", { version: 1, params: {}, members: { name: str() } });
	/** A remote object over the provider: `bump` answers its code's number. */
	const Gated = remote("app.gated", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { label: str() },
		methods: { bump: method(undefined, int()) },
	});

	/** Serves `Slow`, whose native opens once `opened` resolves. */
	function serveSlow(h: FacetHost<TestPrincipal>, opened: Promise<void>): void {
		h.serve(Slow, (_, self) => {
			self.open(
				async () => {
					await opened;
					return null;
				},
				() => {},
			);
			return { name: constant("slow") };
		});
	}

	/** Serves the provider labelled `name`, needing `Slow` when `slow`, its keys persisted when `persisted`. */
	function serveProvider(h: FacetHost<TestPrincipal>, name: string, options: { slow?: boolean; persisted?: boolean }) {
		h.serve(Provider, (_, self) => {
			if (options.slow === true) self.get(Slow, {});
			const entries = self.document(options.persisted === true ? PersistedEntries : Entries);
			return {
				name: constant(name),
				entries,
				set: async (n: number, ctx: Context) => {
					await entries.change(
						"x",
						(draft) => {
							draft.n = n;
						},
						ctx,
					);
					return null;
				},
			};
		});
	}

	/**
	 * Serves `Gated` as code `code`: its label over the provider's name (or its key `k`), `bump` first awaiting `gate`;
	 * needing `Slow` too when `slow`.
	 */
	function serveGated(
		h: FacetHost<TestPrincipal>,
		code: number,
		options: { gate?: Promise<void>; pin?: boolean; slow?: boolean },
	) {
		h.serve(Gated, (_, _principal, self) => {
			const provider = self.get(Provider, {});
			if (options.slow === true) self.get(Slow, {});
			const label =
				options.pin === true
					? self.derive([provider.entries.at("k")], ([entry]) => `v${code} ${entry.n}`)
					: self.derive([provider.name], ([name]) => `v${code} ${name}`);
			return {
				label,
				bump: async () => {
					await options.gate;
					return code;
				},
			};
		});
	}

	it("a call arriving while the old attempt drains and the successor's request opens waits for the new code (never not_ready)", async () => {
		const gate = Promise.withResolvers<void>();
		const opened = Promise.withResolvers<void>();
		const { server, client } = await linked((h) => {
			serveProvider(h, "p1", {});
			serveGated(h, 1, { gate: gate.promise });
		});
		const gated = await client.get(Gated, {}, context);
		const old = gated.bump(context);
		await transported();
		const report = await server.reload(
			[
				{
					name: "@test/app",
					facet: defineFacet<TestPrincipal>((h) => {
						serveSlow(h, opened.promise);
						serveProvider(h, "p2", {});
						serveGated(h, 2, { slow: true });
					}),
				},
			],
			context,
		);
		// The new code of `Gated` needs `Slow`, a new type still opening: its old attempt stays open meanwhile.
		expect(report.objects).toEqual([
			{ object: "app.gate-provider", kind: "restarted" },
			{ object: "app.gated", kind: "restarted" },
		]);
		// The old attempt still runs its call, so the hold stays bound: the client sees live and sends new work.
		const outcome = gated.bump(context).then(
			(value) => ({ value }),
			(error: ChordError) => ({ code: error.code }),
		);
		await transported();
		expect(gated.state.value).toEqual({ kind: "live" });
		opened.resolve();
		gate.resolve();
		expect(await old).toBe(1);
		expect(await outcome).toEqual({ value: 2 });
		await transported();
		expect(gated.label.value).toBe("v2 p2");
		await client.close(context);
		await server.close(context);
	});
});

// A call sent after the hold's `loading` by the names it was bound with (as a consumer sends it before it learns of the
// `loading`) is kept as a call in flight at the unbind is: several tests below send their calls that way.
describe('calls in flight across a `loading` unbind (decision "Calls in flight survive a `loading` unbind")', () => {
	/** A remote object on the server: `bump` (granted by code `a` only) and `ping` answer its code's number. */
	const Kept = remote("app.kept", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { label: str() },
		methods: { bump: method(undefined, int()), ping: method(undefined, int()) },
		ticks: { bumper: { gives: ["bump"] } },
	});
	const KEPT = wireNames(Kept, ["bumper"]);
	/** The admission of a `Kept` that grants `bump`. */
	const KEPT_ADMIT = { admit: () => constant(allow({ granted: ["bumper"] })) } as const;
	/** `Kept` v2: its label became an object, which v1 consumers are not mapped to (their version is dropped). */
	const KeptV2 = evolve(Kept, (e) => e.state("label", obj({ text: str() })));
	/** A local type whose factory throws (with params: no host-lifetime object): one needing it parks on its failure. */
	const Broken = local("app.kept-broken", { version: 1, params: { id: int() }, members: { n: int() } });

	/** One code of `Kept`. */
	type KeptCode = {
		/** What `bump` and `ping` answer. */
		readonly n: number;
		readonly grant?: "a" | "b";
		/** Whether it opens a native (a reload then restarts it), which opens once `opened` resolves. */
		readonly native?: boolean;
		readonly opened?: Promise<void>;
		/** What `bump` waits for first. */
		readonly gate?: Promise<void>;
		/** Whether it needs `Broken` (it parks on a failed dependency). */
		readonly broken?: boolean;
		/** Each call that ran on this code, by method. */
		readonly ran?: string[];
	};

	/** `Kept` as `code` (with `Broken` served beside it). */
	function keptFacet(code: KeptCode) {
		return defineFacet<TestPrincipal>((h) => {
			h.serve(Broken, () => {
				throw new Error("broken factory");
			});
			h.serve(
				Kept,
				(_, _principal, _admitted, self) => {
					if (code.native === true)
						self.open(
							async () => {
								await code.opened;
								return null;
							},
							() => {},
						);
					if (code.broken === true) self.get(Broken, { id: 1 });
					const ping = async () => {
						code.ran?.push("ping");
						return code.n;
					};
					const bump = async () => {
						await code.gate;
						code.ran?.push("bump");
						return code.n;
					};
					const label = constant(`v${code.n}`);
					return { label, bump, ping };
				},
				{ admit: () => constant(code.grant === "b" ? allow({}) : allow({ granted: ["bumper"] })) },
			);
		});
	}

	/** A server serving `code` and a raw peer holding its `Kept` as hold 0, bound. */
	async function keptServer(
		code: KeptCode,
		options: { readonly closeTimeout?: number; readonly readyTimeout?: number; readonly ack?: boolean } = {},
	) {
		const server = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			closeTimeout: options.closeTimeout,
			readyTimeout: options.readyTimeout,
			revokedBy: (principal) => (principal.kind === "owner" ? ["owner"] : []),
			onError: () => {},
		});
		await server.load([{ name: "@test/app", facet: keptFacet(code) }], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: options.ack });
		await peer.next("hello");
		hold(peer, 0, Kept);
		await peer.next("bound");
		const reloadFacet = (next: ReturnType<typeof keptFacet>) =>
			server.reload([{ name: "@test/app", facet: next }], context);
		const reload = (next: KeptCode) => reloadFacet(keptFacet(next));
		return { server, peer, reload, reloadFacet };
	}

	/** Sends call `call` of `method` (an index of `Kept` granted as `a`) on hold 0. */
	function call(peer: RawPeer, call: number, method: "bump" | "ping"): void {
		peer.send({ kind: "call", call, hold: 0, method: KEPT.methods[method]! });
	}

	/** The answers (`result`, `error`) the peer received for `call`, taken. */
	function answersTo(peer: RawPeer, id: number): Message[] {
		const answers = peer.received.filter(
			(message) => (message.kind === "result" || message.kind === "error") && message.call === id,
		);
		peer.received.splice(0, peer.received.length, ...peer.received.filter((message) => !answers.includes(message)));
		return answers;
	}

	it("a restart: the running call drains on the old code, one arriving during the drain runs on the new code", async () => {
		const gate = Promise.withResolvers<void>();
		const opened = Promise.withResolvers<void>();
		const ran: string[] = [];
		const { server, peer, reload } = await keptServer({ n: 1, native: true, gate: gate.promise, ran });
		call(peer, 0, "bump");
		await transported();
		const report = await reload({ n: 2, native: true, opened: opened.promise, ran });
		expect(report.objects).toEqual([{ object: "app.kept", kind: "restarted" }]);
		// The hold stays bound while the old instance drains: a call sent now waits at the gate.
		call(peer, 1, "bump");
		await transported();
		gate.resolve();
		expect(partValue((await peer.next("result")).value!)).toBe(1);
		await peer.next("loading");
		await transported();
		// Kept across the `loading`: no answer until the new attempt is live.
		expect(answersTo(peer, 1)).toEqual([]);
		opened.resolve();
		await peer.next("bound");
		const result = await peer.next("result");
		expect([result.call, partValue(result.value!)]).toEqual([1, 2]);
		expect(ran).toEqual(["bump", "bump"]);
		expect(peer.kinds().filter((kind) => kind === "error")).toEqual([]);
		await server.close(context);
	});

	it("a call stuck on the old code past closeTimeout is answered released at the seal, once", async () => {
		const opened = Promise.withResolvers<void>();
		const { server, peer, reload } = await keptServer(
			{ n: 1, native: true, gate: new Promise(() => {}) },
			{ closeTimeout: 30 },
		);
		call(peer, 0, "bump");
		await transported();
		await reload({ n: 2, native: true, opened: opened.promise });
		await peer.next("loading");
		const error = await peer.next("error");
		expect(error).toMatchObject({ call: 0, error: { error: { code: "released" } } });
		opened.resolve();
		await peer.next("bound");
		await transported();
		expect(answersTo(peer, 0)).toEqual([]);
		await server.close(context);
	});

	it("a kept call takes the gate's rejection: the parked cause, or unavailable after readyTimeout", async () => {
		const parked = await keptServer({ n: 1, native: true });
		const opened = Promise.withResolvers<void>();
		await parked.reload({ n: 2, native: true, opened: opened.promise, broken: true });
		call(parked.peer, 0, "ping");
		opened.resolve();
		const failed = await parked.peer.next("failed");
		expect(failed.cause).toMatchObject({ kind: "waiting" });
		const rejected = await parked.peer.next("error");
		expect(rejected).toMatchObject({
			call: 0,
			error: { error: { message: expect.stringContaining("broken factory") } },
		});
		await parked.server.close(context);

		const timed = await keptServer({ n: 1, native: true }, { readyTimeout: 60 });
		await timed.reload({ n: 2, native: true, opened: new Promise(() => {}) });
		call(timed.peer, 0, "ping");
		await timed.peer.next("loading");
		const timeout = await timed.peer.next("error");
		// Bounded by readyTimeout (here the new attempt's own deadline fails it first).
		expect(timeout).toMatchObject({
			call: 0,
			error: { error: { code: "unavailable", message: expect.stringContaining("60 ms") } },
		});
		await timed.server.close(context);
	});

	it("a kept call aborted or released by its consumer gets no answer and never runs", async () => {
		const ran: string[] = [];
		const opened = Promise.withResolvers<void>();
		const { server, peer, reload } = await keptServer({ n: 1, native: true, ran });
		await reload({ n: 2, native: true, opened: opened.promise, ran });
		call(peer, 0, "ping");
		call(peer, 1, "ping");
		await peer.next("loading");
		peer.send({ kind: "abort", call: 0 });
		await transported();
		opened.resolve();
		await peer.next("bound");
		expect((await peer.next("result")).call).toBe(1);
		await transported();
		expect(answersTo(peer, 0)).toEqual([]);
		expect(ran).toEqual(["ping"]);
		// A release while kept: the call goes with the hold.
		const second = Promise.withResolvers<void>();
		await reload({ n: 3, native: true, opened: second.promise, ran });
		call(peer, 2, "ping");
		await peer.next("loading");
		peer.send({ kind: "release", hold: 0 });
		await transported();
		second.resolve();
		await transported();
		expect(answersTo(peer, 2)).toEqual([]);
		expect(ran).toEqual(["ping"]);
		await server.close(context);
	});

	it("across a grant change a kept call runs by name: one the new grant lacks fails forbidden", async () => {
		const opened = Promise.withResolvers<void>();
		const { server, peer, reload } = await keptServer({ n: 1, native: true });
		await reload({ n: 2, grant: "b", native: true, opened: opened.promise });
		call(peer, 0, "bump");
		call(peer, 1, "ping");
		await peer.next("loading");
		opened.resolve();
		const fresh = await peer.next("bound");
		expect(fresh.holds[0]!.granted).toEqual([]);
		const missing = await peer.next("error");
		expect(missing).toMatchObject({ call: 0, error: { error: { code: "forbidden" } } });
		const result = await peer.next("result");
		expect([result.call, partValue(result.value!)]).toEqual([1, 2]);
		await server.close(context);
	});

	it("a kept call of a version the new code drops is rejected contract_mismatch with the hold's failed", async () => {
		const opened = Promise.withResolvers<void>();
		const ran: string[] = [];
		const { server, peer, reloadFacet } = await keptServer({ n: 1, native: true });
		const v2 = defineFacet<TestPrincipal>((h) =>
			h.serve(
				KeptV2,
				(_, _principal, _admitted, self) => {
					self.open(
						async () => {
							await opened.promise;
							return null;
						},
						() => {},
					);
					const ping = async () => {
						ran.push("ping");
						return 2;
					};
					return { label: constant({ text: "v2" }), bump: ping, ping };
				},
				KEPT_ADMIT,
			),
		);
		await reloadFacet(v2);
		call(peer, 0, "ping");
		await peer.next("loading");
		opened.resolve();
		const failed = await peer.next("failed");
		expect(failed.cause).toMatchObject({ kind: "waiting", error: { error: { code: "contract_mismatch" } } });
		expect(await peer.next("error")).toMatchObject({ call: 0, error: { error: { code: "contract_mismatch" } } });
		expect(ran).toEqual([]);
		await server.close(context);
	});

	it("a call by the old names crossing the loading on the wire waits at the gate, never not_ready", async () => {
		const opened = Promise.withResolvers<void>();
		const { server, peer, reload } = await keptServer({ n: 1, native: true });
		await reload({ n: 2, native: true, opened: opened.promise });
		// Sent as a consumer sends it before it learns of the `loading`: by the names it was bound with.
		await peer.next("loading");
		call(peer, 0, "bump");
		await transported();
		expect(answersTo(peer, 0)).toEqual([]);
		opened.resolve();
		await peer.next("bound");
		const result = await peer.next("result");
		expect([result.call, partValue(result.value!)]).toEqual([0, 2]);
		await server.close(context);
	});

	it("a revocation racing the rebind ends the kept call with the link: no result", async () => {
		const ran: string[] = [];
		const { server, peer, reload } = await keptServer({ n: 1, native: true, ran });
		await reload({ n: 2, native: true, opened: new Promise(() => {}), ran });
		call(peer, 0, "ping");
		await peer.next("loading");
		server.revoke("owner", context);
		await transported();
		expect(peer.closed).toBe(true);
		expect(answersTo(peer, 0).filter(({ kind }) => kind === "result")).toEqual([]);
		expect(ran).toEqual([]);
		await server.close(context);
	});

	it("a failed unbind still rejects: a live failure answers its calls with the failure, and calls crossing it too", async () => {
		const gate = Promise.withResolvers<void>();
		let self: Self<TestPrincipal> | undefined;
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(
				Kept,
				(_, _principal, _admitted, declared) => {
					self = declared;
					const ping = async () => {
						await gate.promise;
						return 1;
					};
					return { label: constant("v1"), bump: ping, ping };
				},
				KEPT_ADMIT,
			),
		);
		await server.load([{ name: "@test/app", facet }], context);
		const objects = instancesOf(ChordObject, "attempt");
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b);
		await peer.next("hello");
		hold(peer, 0, Kept);
		await peer.next("bound");
		call(peer, 0, "ping");
		await transported();
		failLive(objects, self!, new ChordError({ code: "unavailable", message: "it broke" }));
		const rejected = await peer.next("error");
		expect(rejected).toMatchObject({ call: 0, error: { error: { message: "it broke" } } });
		await peer.next("failed");
		// Told a failure, the hold takes no calls by the old names: one that crossed the `failed` gets that cause.
		call(peer, 1, "ping");
		expect(await peer.next("error")).toMatchObject({ call: 1, error: { error: { message: "it broke" } } });
		gate.resolve();
		await server.close(context);
	});

	it("a call by the old binding's index crossing a fresh bound of another grant is decoded by the old names (audit F4)", async () => {
		const ran: string[] = [];
		const { server, peer, reload } = await keptServer({ n: 1, ran }, { ack: false });
		peer.ack();
		await reload({ n: 2, grant: "b", ran });
		const bound = await peer.next("bound");
		expect(bound.holds[0]!.granted).toEqual([]);
		// Sent before the consumer applied that `bound`: by the old binding's indexes (`bump` is 0, `ping` in the new).
		call(peer, 0, "bump");
		call(peer, 1, "ping");
		await transported();
		expect(answersTo(peer, 0)).toMatchObject([{ kind: "error", error: { error: { code: "forbidden" } } }]);
		expect(answersTo(peer, 1).map((answer) => answer.kind === "result" && partValue(answer.value!))).toEqual([2]);
		expect(ran).toEqual(["ping"]);
		// Applied and acknowledged: now by the new binding's indexes.
		peer.ack();
		peer.send({ kind: "call", call: 2, hold: 0, method: wireNames(Kept).methods.ping! });
		expect(partValue((await peer.next("result")).value!)).toBe(2);
		expect(ran).toEqual(["ping", "ping"]);
		expect(peer.closed).toBe(false);
		await server.close(context);
	});

	it("fences each unacknowledged bound: A, B, C before any ack, a call between is decoded by what its consumer had applied (slice 14 §2.4)", async () => {
		const ran: string[] = [];
		const { server, peer, reload } = await keptServer({ n: 1, ran }, { ack: false });
		peer.ack();
		// A (granted `bump`, acknowledged), then B (granted nothing) and C (`bump` again), neither acknowledged.
		await reload({ n: 2, grant: "b", ran });
		expect((await peer.next("bound")).holds[0]!.granted).toEqual([]);
		await reload({ n: 3, grant: "a", ran });
		// `bump` and its tick `bumper`.
		expect((await peer.next("bound")).holds[0]!.granted).toEqual([0, 1]);
		// Sent before B was applied: index 0 is A's `bump`.
		peer.send({ kind: "call", call: 0, hold: 0, method: 0 });
		expect(partValue((await peer.next("result")).value!)).toBe(3);
		expect(ran).toEqual(["bump"]);
		// B applied and acknowledged, C not yet: index 0 is B's `ping` (one fence would still decode it by A's names).
		peer.ack();
		peer.send({ kind: "call", call: 1, hold: 0, method: 0 });
		expect(partValue((await peer.next("result")).value!)).toBe(3);
		expect(ran).toEqual(["bump", "ping"]);
		// C acknowledged: index 0 is `bump` again.
		peer.ack();
		peer.send({ kind: "call", call: 2, hold: 0, method: 0 });
		expect(partValue((await peer.next("result")).value!)).toBe(3);
		expect(ran).toEqual(["bump", "ping", "bump"]);
		expect(peer.closed).toBe(false);
		await server.close(context);
	});

	it('keeps rebindings under the window (decision "Answers go past the window"): another grant\'s third bound waits for an ack', async () => {
		const { server, peer, reload } = await keptServer({ n: 1 }, { ack: false });
		// The first bound (an answer) and B's rebinding (a push) fill the window.
		await reload({ n: 2, grant: "b" });
		expect((await peer.next("bound")).holds[0]!.granted).toEqual([]);
		await reload({ n: 3, grant: "a" });
		await transported();
		expect(peer.kinds().filter((kind) => kind === "bound")).toEqual([]);
		peer.ack();
		expect((await peer.next("bound")).holds[0]!.granted).toEqual([0, 1]);
		await server.close(context);
	});

	it("drops a fence with the ack of its bound: a consumer that never calls keeps none (GC)", async () => {
		// The live attempt alone: a sealed one keeps the error it was sealed with.
		let self: Self<TestPrincipal> | undefined;
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(
				Kept,
				(_, _principal, _admitted, declared) => {
					self = declared;
					return { label: constant("v1"), bump: async () => 1, ping: async () => 1 };
				},
				KEPT_ADMIT,
			),
		);
		await server.load([{ name: "@test/app", facet }], context);
		const objects = instancesOf(ChordObject, "attempt");
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		// It acknowledges every `bound` and sends no call.
		const peer = new RawPeer(b);
		await peer.next("hello");
		hold(peer, 0, Kept);
		await peer.next("bound");
		// Each failure it is told is what the fence of the next `bound` keeps for calls sent before it.
		const failures: WeakRef<ChordError>[] = [];
		for (let round = 0; round < 4; round++) {
			const error = new ChordError({ code: "unavailable", message: `failure ${round}` });
			failures.push(new WeakRef(error));
			failLive(objects, self!, error);
			await peer.next("failed");
			peer.send({ kind: "retry", hold: 0, hops: 16 });
			await peer.next("bound");
			await transported();
		}
		// Every `bound` was acknowledged: no fence is left to keep what the consumer was told before it. (The last
		// failure is still reachable from this test's own frame, fences or not.)
		await expectCollected(...failures.slice(0, -1));
		await server.close(context);
	});

	it("a call crossing a removal's failed gets the removal's cause, never not_ready (audit F3)", async () => {
		const { server, peer } = await keptServer({ n: 1 });
		await server.reload([], context);
		const failed = await peer.next("failed");
		expect(failed.cause).toMatchObject({ kind: "waiting", error: { error: { code: "unavailable" } } });
		// Sent as a consumer sends it before the `failed` reaches it.
		call(peer, 0, "ping");
		const answer = await peer.next("error");
		expect(answer.error).toEqual(failed.cause.error);
		await server.close(context);
	});

	it("a call crossing a version refusal's failed gets contract_mismatch, never not_ready (audit F3)", async () => {
		const { server, peer, reloadFacet } = await keptServer({ n: 1 });
		// The new code serves version 2 only: the version 1 hold is refused.
		const answer = async () => 2;
		const v2 = defineFacet<TestPrincipal>((h) =>
			h.serve(KeptV2, () => ({ label: constant({ text: "v2" }), bump: answer, ping: answer }), KEPT_ADMIT),
		);
		await reloadFacet(v2);
		const failed = await peer.next("failed");
		expect(failed.cause).toMatchObject({ kind: "waiting", error: { error: { code: "contract_mismatch" } } });
		call(peer, 0, "ping");
		expect(await peer.next("error")).toMatchObject({ call: 0, error: { error: { code: "contract_mismatch" } } });
		await server.close(context);
	});

	describe("through a relay", () => {
		/** `Kept` placed on a session's worker. */
		const PlacedKept = remote("app.placed-kept", {
			version: 1,
			params: { session: str() },
			hostAddress: ({ session }) => Session({ id: session }),
			state: { label: str() },
			methods: { ping: method(undefined, int()) },
		});

		/** Serves `PlacedKept` answering `n` (recorded in `ran`), with a native that opens once `opened` resolves. */
		function servePlacedKept(h: FacetHost<TestPrincipal>, n: number, ran: number[], opened?: Promise<void>): void {
			h.serve(PlacedKept, (_, _principal, self) => {
				self.open(
					async () => {
						await opened;
						return null;
					},
					() => {},
				);
				const ping = async () => {
					ran.push(n);
					return n;
				};
				return { label: constant(`v${n}`), ping };
			});
		}

		it("a worker's restart: the tab's kept call crosses the forwarded loading and is answered by the new code", async () => {
			const ran: number[] = [];
			const { tab, workers, server } = await relayed({ worker: (h) => servePlacedKept(h, 1, ran) });
			const kept = await tab.get(PlacedKept, { session: "S1" }, context);
			const states = statesOf(await kept.state.watch(context));
			const opened = Promise.withResolvers<void>();
			const worker = workers.get("session|S1")!;
			await worker.reload(
				[
					{
						name: "@test/worker",
						facet: defineFacet<TestPrincipal>((h) => servePlacedKept(h, 2, ran, opened.promise)),
					},
				],
				context,
			);
			// Still live during the drain: the call goes out and waits at the worker's gate.
			const answer = kept.ping(context);
			await transported();
			expect(states).toEqual(["loading"]);
			opened.resolve();
			expect(await answer).toBe(2);
			await transported();
			expect(states).toEqual(["loading", "live"]);
			expect(ran).toEqual([2]);
			await server.close(context);
		});

		it("a downstream drop while the call is kept aborts it on the worker: it never runs", async () => {
			const ran: number[] = [];
			const { tab, workers, server, tabLink } = await relayed({ worker: (h) => servePlacedKept(h, 1, ran) });
			const kept = await tab.get(PlacedKept, { session: "S1" }, context);
			const opened = Promise.withResolvers<void>();
			const worker = workers.get("session|S1")!;
			await worker.reload(
				[
					{
						name: "@test/worker",
						facet: defineFacet<TestPrincipal>((h) => servePlacedKept(h, 2, ran, opened.promise)),
					},
				],
				context,
			);
			const answer = rejection(kept.ping(context));
			await transported();
			tabLink.close();
			expect(await answer).toMatchObject({ code: "unavailable" });
			await transported();
			opened.resolve();
			await transported();
			expect(ran).toEqual([]);
			await server.close(context);
		});
	});
});
