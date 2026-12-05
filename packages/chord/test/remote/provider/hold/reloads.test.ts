// Holds across reloads, live failures, publish races and failed mappings.

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, hostKind, int, local, method, num, obj, remote, str } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import {
	allow,
	type Ctx,
	createHost,
	defineFacet,
	type FacetHost,
	type Reference,
	type Self,
} from "../../../../src/host/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { defineJob } from "../../../../src/jobs/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { defineRegistry } from "../../../../src/registries/index.ts";
import { constant, type Writable } from "../../../../src/state/index.ts";
import { failLive, SERVER_ADDRESS, Server, type TestPrincipal } from "../../../support/hosts.ts";
import {
	forEachCodec,
	linked,
	PlacedNotes,
	partValue,
	RawPeer,
	relayed,
	serveNotes,
	statesOf,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	instancesOf,
	rejection,
	valuesOf,
} from "../../../support/observation.ts";
import { hold, N, reloadServer, Shown, serveShown, serveShownV2 } from "./hold-test-support.ts";

describe("holds across a reload (slice 7b §6)", () => {
	it("a restarted object's holds see loading, then a fresh bound", async () => {
		const { server, client } = await linked((h) => serveShown(h, "v1", true));
		const shown = await client.get(Shown, {}, context);
		const states = statesOf(await shown.state.watch(context));
		const label = changesOf(await shown.label.watch(context));
		await reloadServer(server, (h) => serveShown(h, "v2", true));
		await transported();
		expect(states).toEqual(["loading", "live"]);
		expect(valuesOf(label)).toEqual(["v2"]);
		await server.close(context);
	});

	it("a version the new code no longer accepts unbinds its holds (version); a later reload accepting it binds them", async () => {
		const { server, client } = await linked((h) => serveShown(h, "v1"));
		const shown = await client.get(Shown, {}, context);
		await reloadServer(server, (h) => serveShownV2(h, "v2", false));
		await transported();
		expect(shown.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "contract_mismatch" } },
		});
		expect(await rejection(shown.bump(context))).toMatchObject({ code: "contract_mismatch" });
		await reloadServer(server, (h) => serveShownV2(h, "v3", true));
		await transported();
		expect(shown.state.value).toEqual({ kind: "live" });
		expect(shown.label.value).toBe("v3");
		await server.close(context);
	});

	it("a removed type unbinds its holds (not_served); served again, they bind and a derive over them heals", async () => {
		const Panel = local("app.panel", { version: 1, params: {}, members: { text: str() } });
		const { server, client } = await linked((h) => serveShown(h, "v1"));
		await client.reload(
			[
				{
					name: "@test/panel",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(Panel, (_, self) => {
							const shown = self.get(Shown, {});
							return { text: self.derive([shown.label], ([label]) => `panel ${label}`) };
						}),
					),
				},
			],
			context,
		);
		const panel = await client.get(Panel, {}, context);
		const shown = client.hold(Shown, {}, context);
		await server.reload([], context);
		await transported();
		expect(shown.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { code: "unavailable" } },
		});
		// The dependent stays live (R18) with its last value.
		expect(panel.state.value).toEqual({ kind: "live" });
		expect(panel.text.value).toBe("panel v1");
		await server.reload(
			[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => serveShown(h, "v2")) }],
			context,
		);
		await transported();
		expect(shown.state.value).toEqual({ kind: "live" });
		expect(panel.text.value).toBe("panel v2");
		await server.close(context);
	});

	it("a hold unbound while the window is full drops its pending ops; acks of messages sent stay counted", async () => {
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await server.load(
			[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => serveShown(h, "v1")) }],
			context,
		);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: false });
		await peer.next("hello");
		hold(peer, 0, Shown);
		await peer.next("bound");
		// Commits from the server itself as the hold's principal: an answer over the link would send the waiting state.
		const bump = async (ctx: Ctx<TestPrincipal>) => (await ctx.get(Shown, {})).bump(ctx);
		for (let commit = 0; commit < 3; commit++) await server.root(bump, context, { principal: { kind: "owner" } });
		// One state in flight with the bound: the third commit's ops wait in their pending queue.
		await peer.next("state");
		await server.reload([], context);
		await transported();
		expect((await peer.next("failed")).cause).toMatchObject({ kind: "waiting" });
		peer.ack();
		peer.ack();
		await transported();
		expect(peer.kinds()).toEqual([]);
		await server.close(context);
	});

	it("a restart sends each bound hold loading, then one fresh bound with the new instance's values", async () => {
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await server.load(
			[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => serveShown(h, "v1")) }],
			context,
		);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b);
		const SHOWN = wireNames(Shown);
		await peer.next("hello");
		hold(peer, 0, Shown);
		hold(peer, 1, Shown);
		await peer.next("bound");
		await transported();
		peer.received.length = 0;
		await reloadServer(server, (h) => serveShown(h, "v2"));
		await transported();
		expect(new Set(peer.kinds())).toEqual(new Set(["loading", "bound"]));
		const entries = peer.received.flatMap((message) => (message.kind === "bound" ? message.holds : []));
		expect(entries.map(({ hold }) => hold).sort()).toEqual([0, 1]);
		for (const entry of entries) expect(SHOWN.named(entry.members)).toEqual({ label: "v2", n: 0 });
		await server.close(context);
	});

	it("reloads during a full window: calls are answered by the old names until the fresh bound goes (audit A9)", async () => {
		const Two = remote("app.two-grants", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { label: str() },
			methods: { bump: method(undefined, int()), ping: method(undefined, int()) },
			ticks: { bumper: { gives: ["bump"] } },
		});
		/** `Two` whose admission grants `bumper`, which gives `bump` (`a`), or nothing (`b`). */
		const serveTwo = (grant: "a" | "b", label: string) =>
			defineFacet<TestPrincipal>((h) =>
				h.serve(
					Two,
					(_, _principal, _admitted, self) => {
						const doc = self.document(N);
						const ping = async () => 7;
						const bump = async (ctx: Context) => {
							await doc.change((draft) => {
								draft.n += 1;
							}, ctx);
							return doc.value.n;
						};
						return { label: constant(label), bump, ping };
					},
					{ admit: () => constant(grant === "a" ? allow({ granted: ["bumper"] }) : allow({})) },
				),
			);
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await server.load([{ name: "@test/app", facet: serveTwo("a", "v1") }], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: false });
		const A = wireNames(Two, ["bumper"]);
		await peer.next("hello");
		hold(peer, 0, Two);
		await peer.next("bound");
		// A second message in flight: the window (two) is full.
		const changed = defineFacet<TestPrincipal>((h) =>
			h.serve(
				Two,
				(_, _principal, _admitted, self) => ({
					label: self.derive([self.document(N)], ([d]) => `n ${d.n}`),
					bump: async () => 0,
					ping: async () => 7,
				}),
				{ admit: () => constant(allow({ granted: ["bumper"] })) },
			),
		);
		await server.reload([{ name: "@test/app", facet: changed }], context);
		await peer.next("bound");
		// Restarts while the window is full: the fresh bound waits for a slot, the hold answers by its old names.
		await server.reload([{ name: "@test/app", facet: serveTwo("a", "v2") }], context);
		await transported();
		peer.send({ kind: "call", call: 0, hold: 0, method: A.methods.bump! });
		expect(partValue((await peer.next("result")).value!)).toBe(1);
		// The new code grants nothing: a method of the old names not granted is refused.
		await server.reload([{ name: "@test/app", facet: serveTwo("b", "v3") }], context);
		await transported();
		peer.send({ kind: "call", call: 1, hold: 0, method: A.methods.bump! });
		expect(await peer.next("error")).toMatchObject({ error: { error: { code: "forbidden" } } });
		peer.send({ kind: "call", call: 2, hold: 0, method: A.methods.ping! });
		expect(partValue((await peer.next("result")).value!)).toBe(7);
		expect(peer.kinds().filter((kind) => kind === "bound")).toEqual([]);
		peer.ack();
		const fresh = await peer.next("bound");
		expect(fresh.holds[0]).toMatchObject({ hold: 0, granted: [] });
		expect(wireNames(Two).named(fresh.holds[0]!.members)).toEqual({ label: "v3" });
		await server.close(context);
	});

	it("collects the old instance while the hold's fresh bound waits for a slot (Astra, audit A9 GC)", async () => {
		const Type = remote("astra.audit-gc", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: int() },
		});
		let declared: Self<TestPrincipal> | undefined;
		const facet = (n: number) =>
			defineFacet<TestPrincipal>((h) =>
				h.serve(Type, (_, _principal, self) => {
					declared = self;
					return { n: constant(n) };
				}),
			);
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await server.load([{ name: "@astra/audit-gc", facet: facet(1) }], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: false });
		await peer.next("hello");
		hold(peer, 0, Type);
		await peer.next("bound");
		// A second bound in flight: the window is full.
		await server.reload([{ name: "@astra/audit-gc", facet: facet(2) }], context);
		await peer.next("bound");
		const retired = new WeakRef(declared!);
		declared = undefined;
		await server.reload([{ name: "@astra/audit-gc", facet: facet(3) }], context);
		await transported();
		await flushed();
		// Its fresh bound waits for an ack; the hold keeps the old names for calls, not the old instance.
		expect(peer.kinds().filter((kind) => kind === "bound")).toEqual([]);
		await expectCollected(retired);
		peer.ack();
		await peer.next("bound");
		await server.close(context);
	});

	it("a hold waiting for a window slot whose slot frees between the old attempt's seal and its end binds safely", async () => {
		const Window = remote("app.window", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: int() },
			methods: { bump: method(undefined, int()), slow: method(undefined, str()), start: method() },
		});
		const Wait = defineJob("app.window-wait", { version: 1, args: obj({}), result: str() });
		const gate = Promise.withResolvers<void>();
		/** Called once the old attempt's seal cut the job's run: the test frees the window's slots then. */
		let atSeal = (): void => {};
		const serveWindow = (code: string) =>
			defineFacet<TestPrincipal>((h) =>
				h.serve(Window, (_, _principal, self) => {
					self.open(
						async () => code,
						() => {},
					);
					const doc = self.document(N);
					const job = self.job(Wait, {
						run: (_args, ctx) =>
							new Promise<string>((resolve) =>
								ctx.abortSignal?.addEventListener("abort", () => {
									atSeal();
									resolve("cut");
								}),
							),
					});
					return {
						n: self.derive([doc], ([d]) => d.n),
						bump: async (ctx: Context) => {
							await doc.change((draft) => {
								draft.n += 1;
							}, ctx);
							return doc.value.n;
						},
						start: async (ctx: Context) => {
							await job.start({}, ctx);
							return null;
						},
						slow: async () => {
							await gate.promise;
							return `${code} slow`;
						},
					};
				}),
			);
		const errors: string[] = [];
		const server = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			onError: (error) => errors.push(error.kind),
		});
		await server.load([{ name: "@test/app", facet: serveWindow("v1") }], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const peer = new RawPeer(b, { ack: false });
		const names = wireNames(Window);
		await peer.next("hello");
		hold(peer, 0, Window);
		await peer.next("bound");
		peer.ack();
		peer.send({ kind: "call", call: 0, hold: 0, method: names.methods.start! });
		await peer.next("result");
		// Two messages unacknowledged: the window (two) is full.
		peer.send({ kind: "call", call: 1, hold: 0, method: names.methods.bump! });
		await peer.next("state");
		peer.send({ kind: "call", call: 2, hold: 0, method: names.methods.bump! });
		await peer.next("result");
		await peer.next("result");
		await transported();
		// A running call keeps the old attempt open; the acks come right at its seal (the job's run is cut there).
		peer.send({ kind: "call", call: 3, hold: 0, method: names.methods.slow! });
		await transported();
		atSeal = () => {
			peer.ack();
			peer.ack();
		};
		await server.reload([{ name: "@test/app", facet: serveWindow("v2") }], context);
		// A second hold during the drain: it binds the old attempt shown live, but waits for a slot.
		hold(peer, 1, Window);
		await transported();
		gate.resolve();
		expect(partValue((await peer.next("result")).value!)).toBe("v1 slow");
		await transported();
		await transported();
		expect(errors).not.toContain("protocol_error");
		expect(peer.closed).toBe(false);
		// Both holds end on the new code.
		for (let rounds = 0; rounds < 10 && !peer.received.some((m) => m.kind === "bound"); rounds++) await transported();
		peer.ack();
		peer.ack();
		await transported();
		const bound = peer.received.filter((message) => message.kind === "bound").flatMap(({ holds }) => holds);
		expect(new Set(bound.map(({ hold }) => hold))).toEqual(new Set([0, 1]));
		await server.close(context);
	});

	it("through a relay: a worker's reload reaches the tab as it reaches a direct consumer", async () => {
		const { tab, workers, server } = await relayed();
		const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
		const worker = workers.get("session|S1")!;
		const states = statesOf(await notes.state.watch(context));
		await worker.reload([], context);
		await transported();
		expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		await worker.reload(
			[{ name: "@test/worker", facet: defineFacet<TestPrincipal>((h) => void serveNotes(h, PlacedNotes)) }],
			context,
		);
		await transported();
		expect(notes.state.value).toEqual({ kind: "live" });
		expect(states.at(-1)).toBe("live");
		await server.close(context);
	});

	it('a reference made during a version-dropping reload\'s drain joins the old live binding: no fresh admission (decision "References share one wire hold", accepted difference 2)', async () => {
		const gate = Promise.withResolvers<void>();
		const { server, client } = await linked((h) =>
			h.serve(Shown, () => ({
				label: constant("v1"),
				n: constant(0),
				bump: async () => {
					await gate.promise;
					return 1;
				},
			})),
		);
		const a = (await client.get(Shown, {}, context)) as Reference<typeof Shown>;
		// A running call keeps the old attempt open: it drains after the reload commits.
		const running = a.bump(context);
		await transported();
		await reloadServer(server, (h) => serveShownV2(h, "v2", false));
		await transported();
		expect(a.state.value).toEqual({ kind: "live" });
		const b = client.hold(Shown, {}, context);
		expect([b.state.value, b.label.value, server.activity.value.references]).toEqual([{ kind: "live" }, "v1", 1]);
		// A separate consumer's new hold is admitted against the new code: v1 is no longer accepted.
		const other = createHost<TestPrincipal>({ onError: () => {} });
		await other.load([], context);
		const [near, far] = memoryLinkPair();
		server.accept(near, { principal: { kind: "owner" }, codec: testCodec() }, context);
		other.connect(far, { principal: { kind: "server" }, codec: testCodec() }, context);
		const fresh = other.hold(Shown, {}, context);
		await transported();
		expect(fresh.state.value).toMatchObject({ kind: "failed", cause: { error: { code: "contract_mismatch" } } });
		gate.resolve();
		expect(await running).toBe(1);
		await transported();
		// After the drain both references leave the old binding together.
		expect([a.state.value, b.state.value]).toMatchObject([
			{ kind: "failed", cause: { error: { code: "contract_mismatch" } } },
			{ kind: "failed", cause: { error: { code: "contract_mismatch" } } },
		]);
		await other.close(context);
		await server.close(context);
	});

	it('two references sharing one hold (decision "References share one wire hold") follow a restart, a dropped version and a removal together', async () => {
		const { server, client } = await linked((h) => serveShown(h, "v1", true));
		const a = await client.get(Shown, {}, context);
		const b = await client.get(Shown, {}, context);
		await transported();
		expect(server.activity.value.references).toBe(1);
		const states = [statesOf(await a.state.watch(context)), statesOf(await b.state.watch(context))];
		await reloadServer(server, (h) => serveShown(h, "v2", true));
		await transported();
		expect([a.label.value, b.label.value]).toEqual(["v2", "v2"]);
		await reloadServer(server, (h) => serveShownV2(h, "v3", false));
		await transported();
		await server.reload([], context);
		await transported();
		await reloadServer(server, (h) => serveShown(h, "v4"));
		await transported();
		expect([a.label.value, b.label.value]).toEqual(["v4", "v4"]);
		// Each reference sees what one hold of its own would have: the restart, the dropped version, the removal while
		// failed (no change), the type served again.
		const followed = ["loading", "live", "loading", "failed", "loading", "live"];
		expect(states.map((each) => each.map((state) => state.replace(/:.*/, "")))).toEqual([followed, followed]);
		expect(server.activity.value.references).toBe(1);
		await server.close(context);
	});
});

describe("holds across more than one reload (fix round 1)", () => {
	it("keeps a real subscriber when a changed constant later becomes dynamic", async () => {
		type P = { kind: "server" } | { kind: "tab" };
		const Server = hostKind("sol-server");
		const Type = remote("sol.wire", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { x: int() },
			methods: { set: method(int()) },
		});
		const Doc = defineDocument("wire", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });
		const facet = (choice: { kind: "constant"; n: number } | { kind: "dynamic" }) =>
			defineFacet<P>((h) =>
				h.serve(Type, (_, _principal, self) => {
					const doc = self.document(Doc);
					return {
						x: choice.kind === "constant" ? constant(choice.n) : self.derive([doc], ([value]) => value.n),
						set: async (n: number, ctx: Context) => {
							await doc.change((draft) => {
								draft.n = n;
							}, ctx);
							return null;
						},
					};
				}),
			);
		const server = createHost<P>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const tab = createHost<P>({ onError: () => {} });
		try {
			await server.load([{ name: "@sol/wire", facet: facet({ kind: "constant", n: 1 }) }], context);
			await tab.load([], context);
			const [up, down] = memoryLinkPair();
			server.accept(up, { principal: { kind: "tab" } }, context);
			tab.connect(down, { principal: { kind: "server" } }, context);
			const held = await tab.get(Type, {}, context);
			await server.reload([{ name: "@sol/wire", facet: facet({ kind: "constant", n: 2 }) }], context);
			await delivered();
			expect(held.x.value).toBe(2);
			await server.reload([{ name: "@sol/wire", facet: facet({ kind: "dynamic" }) }], context);
			await delivered();
			expect(held.x.value).toBe(0);
			await held.set(7, context);
			await delivered();
			expect(held.x.value).toBe(7);
		} finally {
			await tab.close(context);
			await server.close(context);
		}
	});
});

describe("a hold after its object's live failure (final review)", () => {
	const attempted = instancesOf(ChordObject, "attempt");

	it("follows a member re-exposing another object's source until the admitted commits published (audit A10)", async () => {
		const Point = obj({ n: int() });
		const A = local("app.foreign", { version: 1, params: {}, members: { x: Point } });
		const B = remote("app.reexposing", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { x: Point },
		});
		let foreign: Writable<{ n: number }> | undefined;
		let self: Self<TestPrincipal> | undefined;
		const { server, client } = await linked((h) => {
			h.serve(A, (_, s) => {
				foreign = s.writable({ n: 0 });
				return { x: s.derive([foreign], ([value]) => value) };
			});
			h.serve(B, (_, _principal, s) => {
				self = s;
				return { x: s.get(A, {}).x };
			});
		});
		const ref = await client.get(B, {}, context);
		const calls = changesOf(await ref.x.watch(context));
		failLive(attempted, self!, new ChordError({ code: "unavailable", message: "boom" }));
		// A's change lands after B failed, in the window before B's admitted commits published: it shows (one more
		// change), then the member holds with the failure.
		foreign!.set({ n: 1 });
		await delivered();
		expect([ref.x.value, valuesOf(calls)]).toEqual([{ n: 1 }, [{ n: 1 }, { failed: "boom" }]]);
		await client.close(context);
		await server.close(context);
	});
});

forEachCodec(() => {
	describe("a hold placed while a reload publishes (review of 0e1c59248)", () => {
		it("keeps its own fingerprint: refused against the outgoing object's contract, then bound by the new one", async () => {
			const Old = remote("app.republished", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const Next = remote("app.republished", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: num() },
			});
			expect(Next.fingerprint).not.toBe(Old.fingerprint);
			const notify = defineRegistry<string, string>("app.reload-complete", { version: 1 });
			const [second, far] = memoryLinkPair();
			const late = new RawPeer(far);
			const principal = { kind: "owner" } as const;
			let accepted = 0;
			const server = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError(error) {
					// A host callback after the new type table was installed, while the old object still has its contract.
					if (error.kind !== "registry_undeclared") return;
					accepted++;
					server.accept(second, { principal, codec: testCodec() }, context);
				},
			});
			const hold = (peer: RawPeer, Type: typeof Old | typeof Next) =>
				peer.send({
					kind: "hold",
					hold: 0,
					type: Type.name,
					version: 1,
					fingerprint: Type.fingerprint,
					params: "{}",
					address: SERVER_ADDRESS,
				});
			try {
				await server.load(
					[
						{
							name: "@test/app",
							facet: defineFacet<TestPrincipal>((h) => h.serve(Old, () => ({ n: constant(1) }))),
						},
					],
					context,
				);
				const [near, wire] = memoryLinkPair();
				const early = new RawPeer(wire);
				server.accept(near, { principal, codec: testCodec() }, context);
				hold(early, Old);
				await early.next("bound");
				// Its hello and hold wait on the second link until it is accepted.
				hold(late, Next);
				await transported();
				const facet = defineFacet<TestPrincipal>((h, self) => {
					h.serve(Next, () => ({ n: constant(2) }));
					self.contribute(notify, "new");
				});
				const report = await server.reload([{ name: "@test/app", facet }], context);
				await transported();
				expect([report.failed, accepted]).toEqual([[], 1]);
				const shown = late.received.flatMap((message) => {
					if (message.kind === "failed") return [message.cause.error.kind === "chord" ? message.kind : "?"];
					if (message.kind === "bound") return [`bound ${partValue(message.holds[0]!.members[0]!.value)}`];
					return [];
				});
				expect(shown).toEqual(["failed", "bound 2"]);
			} finally {
				await server.close(context);
			}
		});
	});
});

describe("a hold across a reload whose mapping fails (final review)", () => {
	it("gets the member's failure in its fresh bound and heals with the new source (Sol, audit A9)", async () => {
		const W1 = remote("app.swap-failed", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { x: int() },
		});
		const W2 = evolve(W1, (e) => e.state("x", obj({ n: int() })));
		let throws = true;
		let point: Writable<{ n: number }> | undefined;
		const serve = (h: FacetHost<TestPrincipal>, map: (value: { n: number }) => number) =>
			h.serve(
				W2,
				(_, _principal, s) => {
					point = s.writable({ n: 1 });
					return { x: s.derive([point], ([value]) => value) };
				},
				{ accepts: { 1: { state: { x: map } } } },
			);
		const { server, client } = await linked((h) => serve(h, (value) => value.n));
		const ref = await client.get(W1, {}, context);
		const calls = changesOf(await ref.x.watch(context));
		// The new instance's mapping throws for its first value.
		const failing = (value: { n: number }) => {
			if (throws) throw new Error("member boom");
			return value.n;
		};
		await server.reload(
			[{ name: "@test/app", facet: defineFacet<TestPrincipal>((h) => serve(h, failing)) }],
			context,
		);
		await delivered();
		// Live, the member failed: its watch got the failure, a read throws it (as a failed member does on the host).
		expect([ref.state.value.kind, valuesOf(calls)]).toEqual(["live", [{ failed: "member boom" }]]);
		expect(() => ref.x.value).toThrow("member boom");
		// It follows the new source: the next value heals it.
		throws = false;
		point!.set({ n: 3 });
		await delivered();
		expect([ref.x.value, valuesOf(calls)]).toEqual([3, [{ failed: "member boom" }, 3]]);
		await client.close(context);
		await server.close(context);
	});
});
