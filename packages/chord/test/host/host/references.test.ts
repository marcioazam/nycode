// Where a reference or a hold goes: principals, the selected provider's checks, acquiring, reconnects.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import { hostKind, int, local, method, remote, str } from "../../../src/contracts/index.ts";
import { broken } from "../../../src/data/index.ts";
import { type Ctx, createHost, defineFacet, type FacetHost, type HostError } from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { jsonPart } from "../../../src/link/internal.ts";
import { constant } from "../../../src/state/index.ts";
import { loaded, SERVER_ADDRESS, Server, Session, type TestPrincipal } from "../../support/hosts.ts";
import {
	forEachCodec,
	grantOf,
	linked,
	NOTES_GRANTED,
	Notes,
	PlacedNotes,
	partValue,
	RawPeer,
	serveNotes,
	testCodec,
	transported,
} from "../../support/links.ts";
import { fakeTimers, flushed, rejection } from "../../support/observation.ts";
import { Info, noErrors, Svc, serveGated } from "./host-test-support.ts";

forEachCodec(() => {
	describe("principals and where a reference goes", () => {
		const Who = remote("app.who", {
			version: 1,
			params: { id: int() },
			hostAddress: () => Server(),
			state: { who: str() },
		});
		const Outer = remote("app.outer", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { who: str() },
		});
		const Inner = local("app.inner", { version: 1, params: { id: int() }, members: { who: str() } });
		const Desk = local("app.desk", { version: 1, params: {}, members: { who: method(undefined, str()) } });
		const Gate = remote("app.gate", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			methods: { who: method(undefined, str()) },
		});
		type P = TestPrincipal;

		/** Serves every type above: `Who` shows the principal its object is for. */
		function serveAll(h: FacetHost<P>, factories: string[]) {
			h.serve(Who, ({ id }, principal) => {
				factories.push(`${id} ${principal.kind}`);
				return { who: constant(principal.kind) };
			});
			h.serve(Outer, (_, _principal, self) => ({ who: self.get(Who, { id: 3 }).who }));
			h.serve(Inner, ({ id }, self) => ({ who: self.get(Who, { id }).who }));
			const who = async (ctx: Ctx<P>) => {
				const ref = await ctx.get(Who, { id: 2 });
				return ref.who.value;
			};
			h.serve(Desk, () => ({ who }));
			h.serve(Gate, () => ({ who }));
		}

		it("host.get acts as the host's principal; a host without one (a client) serves no remote type", async () => {
			const factories: string[] = [];
			const { server } = await linked((h) => serveAll(h, factories));
			expect((await server.get(Who, { id: 1 }, context)).who.value).toBe("server");
			const client = createHost<P>({ onError: () => {} });
			const report = await client.load(
				[{ name: "@test/app", facet: defineFacet<P>((h) => serveAll(h, [])) }],
				context,
			);
			expect(report.failed).toEqual([
				{
					plugin: "@test/app",
					error: expect.objectContaining({
						message: 'plugin "@test/app": app.who: a host without a principal serves only local types',
					}),
				},
			]);
			await client.close(context);
		});

		it("a host without an address serves no remote type, whatever its principal", async () => {
			const host = createHost<P>({ principal: { kind: "server" }, onError: () => {} });
			const report = await host.load(
				[{ name: "@test/app", facet: defineFacet<P>((h) => serveAll(h, [])) }],
				context,
			);
			expect(report.failed).toEqual([
				{
					plugin: "@test/app",
					error: expect.objectContaining({
						message: 'plugin "@test/app": app.who: a host without an address serves only local types',
					}),
				},
			]);
			await host.close(context);
		});

		it("ctx.get acts as ctx.principal: a guest's call gets the guest's view; a local handler's acts as the host", async () => {
			const { server, client } = await linked((h) => serveAll(h, []), { child: { kind: "guest", session: "S1" } });
			expect(await (await client.get(Gate, {}, context)).who(context)).toBe("guest");
			expect(await (await server.get(Desk, {}, context)).who(context)).toBe("server");
		});

		it("self.get acts as a remote object's principal, a local object's as the host's", async () => {
			const { server, client } = await linked((h) => serveAll(h, []), { child: { kind: "guest", session: "S1" } });
			expect((await client.get(Outer, {}, context)).who.value).toBe("guest");
			expect((await server.get(Inner, { id: 4 }, context)).who.value).toBe("server");
		});

		it("identity includes the principal key: equal keys share one object", async () => {
			const factories: string[] = [];
			const host = createHost<P>({
				address: Server(),
				principal: { kind: "guest", session: "S1" },
				principalKey: (principal) => principal.kind,
				onError: () => {},
			});
			await host.load([{ name: "@test/app", facet: defineFacet<P>((h) => serveAll(h, factories)) }], context);
			const [a, b] = memoryLinkPair();
			host.accept(a, { principal: { kind: "guest", session: "S2" }, codec: testCodec() }, context);
			const peer = new RawPeer(b);
			await host.get(Who, { id: 1 }, context);
			peer.send({
				kind: "hold",
				hold: 0,
				type: Who.name,
				version: Who.version,
				fingerprint: Who.fingerprint,
				params: jsonPart({ id: 1 }),
				address: SERVER_ADDRESS,
			});
			await peer.next("bound");
			expect(factories).toEqual(["1 guest"]);
			const [c, d] = memoryLinkPair();
			host.accept(c, { principal: { kind: "owner" }, codec: testCodec() }, context);
			const owner = new RawPeer(d);
			owner.send({
				kind: "hold",
				hold: 0,
				type: Who.name,
				version: Who.version,
				fingerprint: Who.fingerprint,
				params: jsonPart({ id: 1 }),
				address: SERVER_ADDRESS,
			});
			await owner.next("bound");
			expect(factories).toEqual(["1 guest", "1 owner"]);
		});

		it("remote objects with empty params are not activated by load; they live while referenced", async () => {
			const factories: string[] = [];
			const Empty = remote("app.empty", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const { server } = await linked((h) =>
				h.serve(Empty, (_, principal) => {
					factories.push(principal.kind);
					return { n: constant(1) };
				}),
			);
			expect(factories).toEqual([]);
			(await server.get(Empty, {}, context)).release();
			await flushed();
			await server.get(Empty, {}, context);
			expect(factories).toEqual(["server", "server"]);
		});

		it("a local type never crosses a link; a remote type without a parent link waits for one", async () => {
			const { client } = await linked(() => {});
			expect(client.hold(Inner, { id: 1 }, context).state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting" },
			});
			expect(await rejection(client.get(Inner, { id: 1 }, context, { readyTimeout: 5 }))).toEqual({
				code: "unavailable",
				message: "app.inner is not served here",
			});
			const alone = createHost<P>({ onError: () => {} });
			await alone.load([], context);
			expect(alone.hold(Who, { id: 1 }, context).state.value).toEqual({ kind: "loading" });
			expect(await rejection(alone.get(Who, { id: 1 }, context, { readyTimeout: 10 }))).toEqual({
				code: "unavailable",
				message: "app.who(1): did not become live within 10 ms",
			});
		});

		it("connect takes one open parent link", async () => {
			const { client } = await linked(() => {});
			expect(() =>
				client.connect(memoryLinkPair()[0], { principal: { kind: "server" }, codec: testCodec() }, context),
			).toThrow("connect: this host has an open parent link");
		});

		it("close closes the links first: the consumer sees the link drop, no gone", async () => {
			const { server, client } = await linked((h) => serveAll(h, []));
			const who = await client.get(Who, { id: 1 }, context);
			const watch = await who.who.watch(context);
			await server.close(context);
			await transported();
			expect(who.state.value).toEqual({ kind: "loading" });
			expect(who.who.value).toBe("owner");
			expect(await Promise.race([watch.closed, transported().then(() => "open")])).toBe("open");
		});
	});
});

describe("the selected provider's own checks for a request made here (fix round 1)", () => {
	const Here = hostKind("app-here");
	const Elsewhere = hostKind("app-elsewhere");
	const shape = { version: 1, params: {}, state: { n: int() } } as const;

	it("waits a same-host remote request the provider's code places elsewhere: invalid/host_address (Astra 4)", async () => {
		const Consumer = remote("app.placed", { ...shape, hostAddress: () => Here() });
		const Provider = remote("app.placed", { ...shape, hostAddress: () => Elsewhere() });
		const host = createHost({ address: Here(), principal: { kind: "owner" }, onError: () => {} });
		const facet = defineFacet((h) => h.serve(Provider, () => ({ n: constant(1) })));
		await host.load([{ name: "@app/provider", facet }], context);
		const ref = host.hold(Consumer, {}, context);
		await flushed();
		expect(ref.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "invalid", reason: "host_address" } },
		});
		ref.release();
		await host.close(context);
	});

	it("fails broken when the provider's hostAddress throws: its own code (Sol 7)", async () => {
		const Consumer = remote("app.remote", { ...shape, hostAddress: () => Server() });
		const Provider = remote("app.remote", {
			...shape,
			hostAddress: () => {
				throw new Error("provider address bug");
			},
		});
		const server = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const client = createHost({ onError: () => {} });
		const facet = defineFacet((h) => h.serve(Provider, () => ({ n: constant(1) })));
		await server.load([{ name: "@app/provider", facet }], context);
		await client.load([], context);
		const [down, up] = memoryLinkPair();
		server.accept(down, { principal: { kind: "server" } }, context);
		client.connect(up, { principal: { kind: "server" } }, context);
		const held = client.hold(Consumer, {}, context);
		await transported();
		expect(held.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "broken", error: { message: "app.remote: provider address bug" } },
		});
		// The same throw for a request made on the provider's host fails it broken too.
		const here = server.hold(Consumer, {}, context);
		expect(here.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		await client.close(context);
		await server.close(context);
	});
});

describe("acquiring: hold and get", () => {
	fakeTimers();

	/** Serves `Svc`, whose open throws `offline` (broken when `failing.broken`) while `failing.left` is above 0. */
	function serveFlaky(h: FacetHost, failing: { left: number; broken: boolean }): void {
		h.serve(Svc, ({ id }, self) => {
			self.open(
				async () => {
					if (failing.left-- <= 0) return;
					throw failing.broken ? broken(new Error("offline")) : new Error("offline");
				},
				() => {},
			);
			return { n: constant(id) };
		});
	}

	const offline = { code: "unavailable", message: "app.svc(1): offline" };

	it("invalid params at once; a local type not served here: hold waits failed, get rejects at its readyTimeout", async () => {
		const host = createHost<TestPrincipal>({ address: Server(), ...noErrors, principal: { kind: "server" } });
		await host.load([{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => void serveNotes(h)) }], context);
		const params = { code: "invalid", reason: "params" };
		expect(() => host.hold(Notes, { session: 1 } as never, context)).toThrow("params");
		expect(await rejection(host.get(Notes, { session: 1 } as never, context))).toMatchObject(params);
		const unserved = { code: "unavailable", message: "app.info is not served here" };
		expect(host.hold(Info, {}, context).state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: unserved },
			retryAt: undefined,
		});
		const got = rejection(host.get(Info, {}, context, { readyTimeout: 5 }));
		await vi.advanceTimersByTimeAsync(5);
		expect(await got).toEqual(unserved);
	});

	it("through transient failures: hold is failed with retryAt, then loading; get waits, then rejects with the last cause", async () => {
		const { host } = await loaded((h) => serveFlaky(h, { left: 5, broken: false }));
		const held = host.hold(Svc, { id: 1 }, context);
		const got = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 1_500 }));
		await flushed();
		expect(held.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "transient", error: offline },
			retryAt: 1_000,
		});
		await vi.advanceTimersByTimeAsync(1_000);
		await flushed();
		expect(held.state.value).toMatchObject({ kind: "failed", retryAt: 3_000 });
		await vi.advanceTimersByTimeAsync(500);
		expect(await got).toEqual(offline);
		// The getter released only its own reference: the hold follows the object's retries.
		await vi.advanceTimersByTimeAsync(1_500);
		expect(held.state.value).toMatchObject({ kind: "failed", retryAt: 7_000 });
	});

	it("a broken failure: hold is failed without retryAt; get releases its reference and rejects at once", async () => {
		const { host } = await loaded((h) => serveFlaky(h, { left: 1, broken: true }));
		const held = host.hold(Svc, { id: 1 }, context);
		expect(await rejection(host.get(Svc, { id: 1 }, context))).toEqual(offline);
		expect(held.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" }, retryAt: undefined });
	});

	it("a cancelled context: no effect on a hold; a get releases its reference and rejects", async () => {
		const gate = Promise.withResolvers<void>();
		const closes: string[] = [];
		const { host } = await loaded((h) => serveGated(h, gate.promise, closes));
		const { context: cancellable, cancel } = withCancel(context);
		const held = host.hold(Svc, { id: 1 }, cancellable);
		const got = host.get(Svc, { id: 2 }, cancellable);
		cancel(new Error("user cancelled"));
		await expect(got).rejects.toThrow("user cancelled");
		gate.resolve();
		await flushed();
		expect(held.state.value).toEqual({ kind: "live" });
		// The getter's object ended with its only reference: its late value was closed.
		expect(closes).toEqual(["svc 2 end"]);
	});

	it("host.close: queued calls reject released, references go released, their watches end (race 10)", async () => {
		const gate = Promise.withResolvers<void>();
		const { host } = await loaded((h) => serveGated(h, gate.promise, []));
		const local = host.hold(Svc, { id: 1 }, context);
		const remoteHost = createHost<TestPrincipal>(noErrors);
		await remoteHost.load([], context);
		const remote = remoteHost.hold(Notes, { session: "S1" }, context);
		const call = remote.wait(context);
		const watches = [await local.state.watch(context), await remote.state.watch(context)];
		await Promise.all([host.close(context), remoteHost.close(context)]);
		expect(await rejection(call)).toEqual({ code: "released", reason: "closed", message: "the host is closed" });
		expect([local.state.value, remote.state.value]).toMatchObject([{ kind: "ended" }, { kind: "ended" }]);
		expect(await Promise.all(watches.map(({ closed }) => closed))).toEqual([{ kind: "ended" }, { kind: "ended" }]);
	});
});

forEachCodec(() => {
	describe("connect after a drop", () => {
		it("throws while the previous parent link is open or still closing, and takes the next once it closed (race 4)", async () => {
			const { client, links } = await linked((h) => void serveNotes(h));
			const notes = await client.get(Notes, { session: "S1" }, context);
			const next = (): void =>
				client.connect(memoryLinkPair()[0], { principal: { kind: "server" }, codec: testCodec() }, context);
			// The server's end closes now, the client's a microtask later.
			links[0].close();
			expect(next).toThrow("connect: this host has an open parent link");
			await transported();
			expect(notes.state.value).toEqual({ kind: "loading" });
			expect(next).not.toThrow();
		});
	});
});

forEachCodec(() => {
	describe("where a reference or an arriving hold goes (section 1's table)", () => {
		/** A worker for session S1 serving `PlacedNotes`, a raw peer as its child, and one as its parent when `parent`. */
		async function worker(options: { readonly parent?: boolean } = {}) {
			const errors: HostError[] = [];
			const host = createHost<TestPrincipal>({
				address: Session({ id: "S1" }),
				principal: { kind: "worker", session: "S1" },
				onError: (error) => errors.push(error),
			});
			let parent: RawPeer | undefined;
			if (options.parent === true) {
				const [a, b] = memoryLinkPair();
				host.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
				parent = new RawPeer(b);
			}
			await host.load(
				[{ name: "@test/w", facet: defineFacet<TestPrincipal>((h) => serveNotes(h, PlacedNotes)) }],
				context,
			);
			const [a, b] = memoryLinkPair();
			host.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			return { host, child: new RawPeer(b), parent, errors };
		}

		/** Sends a hold of `PlacedNotes` (or `type`) for `session`, naming the session `address`. */
		function holdOf(peer: RawPeer, session: string, address: string, type: string = PlacedNotes.name, hold = 0) {
			peer.send({
				kind: "hold",
				hold,
				type,
				version: PlacedNotes.version,
				fingerprint: PlacedNotes.fingerprint,
				params: jsonPart({ session }),
				address: { kind: "session", params: { id: address } },
			});
		}

		const misplaced = {
			code: "invalid",
			reason: "host_address",
			message: "app.placed-notes: placed on session, this host is session|S1",
		};

		it("binds a hold of a type served here that names this host's address", async () => {
			const { child } = await worker();
			holdOf(child, "S1", "S1");
			expect((await child.next("bound")).holds[0]).toMatchObject({ hold: 0 });
		});

		it("keeps a hold naming this host whose params the code here places elsewhere waiting: invalid/host_address (code skew, M§1)", async () => {
			const { child } = await worker();
			holdOf(child, "S2", "S1");
			expect(await child.next("failed")).toMatchObject({
				hold: 0,
				cause: { kind: "waiting", error: { kind: "chord", error: misplaced } },
			});
			// A refused hold is kept (a publication or a retry starts it again): the next hold takes the next id.
			holdOf(child, "S2", "S1", PlacedNotes.name, 1);
			expect(await child.next("failed")).toMatchObject({ hold: 1, cause: { kind: "waiting" } });
		});

		it("places a hold by the address it names, never by the name it serves (a relay never captures it)", async () => {
			const { child, parent } = await worker({ parent: true });
			holdOf(child, "S2", "S2");
			const relayed = await parent!.next("hold");
			expect(relayed).toMatchObject({ type: PlacedNotes.name, address: { kind: "session", params: { id: "S2" } } });
			holdOf(child, "S1", "S2", PlacedNotes.name, 1);
			expect(await parent!.next("hold")).toMatchObject({ hold: 1 });
		});

		it("sends a reference made here whose host address is another host over the parent link, though it serves the type", async () => {
			const { host, parent } = await worker({ parent: true });
			const elsewhere = host.hold(PlacedNotes, { session: "S2" }, context);
			const hold = await parent!.next("hold");
			expect(hold).toMatchObject({ type: PlacedNotes.name, address: { kind: "session", params: { id: "S2" } } });
			expect(elsewhere.state.value).toEqual({ kind: "loading" });
			expect(grantOf(await host.get(PlacedNotes, { session: "S1" }, context))).toEqual(NOTES_GRANTED);
		});

		it("sends a hold it cannot serve or route over the parent link, unparsed", async () => {
			const { child, parent } = await worker({ parent: true });
			holdOf(child, "S9", "S9", "app.elsewhere");
			const relayed = await parent!.next("hold");
			expect(relayed).toMatchObject({ type: "app.elsewhere" });
			expect(partValue(relayed.params)).toEqual({ session: "S9" });
		});

		it("never sends a hold from the parent back to it: unavailable (race 8)", async () => {
			const { parent } = await worker({ parent: true });
			holdOf(parent!, "S9", "S9", "app.elsewhere");
			expect(await parent!.next("failed")).toMatchObject({
				hold: 0,
				cause: {
					kind: "broken",
					error: { kind: "chord", error: { code: "unavailable", message: "app.elsewhere is not served here" } },
				},
			});
			expect(parent!.kinds()).toEqual(["hello"]);
		});

		it("refuses a hold it cannot serve or route without a parent link: unavailable", async () => {
			const { child } = await worker();
			holdOf(child, "S9", "S9", "app.elsewhere");
			expect(await child.next("failed")).toMatchObject({
				cause: { kind: "broken", error: { kind: "chord", error: { code: "unavailable" } } },
			});
		});

		it("fails a reference broken with what its hostAddress throws", async () => {
			const Throwing = remote("app.throwing", {
				version: 1,
				params: {},
				hostAddress: () => {
					throw new Error("hostAddress threw");
				},
				state: { n: int() },
			});
			const client = createHost<TestPrincipal>(noErrors);
			await client.load([], context);
			expect(await rejection(client.get(Throwing, {}, context))).toMatchObject({
				message: "app.throwing: hostAddress threw",
			});
			expect(client.hold(Throwing, {}, context).state.value).toMatchObject({ kind: "failed" });
		});
	});
});
