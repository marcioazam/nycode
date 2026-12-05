// Versions and grants together, and live version/member refusals.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import { evolve, int, local, method, obj, remote, str } from "../../../../../src/contracts/index.ts";
import {
	type Admit,
	allow,
	createHost,
	defineFacet,
	deny,
	type FollowObserver,
	type RefState,
} from "../../../../../src/host/index.ts";
import { ChordObject } from "../../../../../src/host/object/object.ts";
import { watchStore } from "../../../../../src/react/stores.ts";
import { constant } from "../../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../../support/hosts.ts";
import { linked, statesOf, tickLabel } from "../../../../support/links.ts";
import { delivered, flushed, instancesOf, rejection } from "../../../../support/observation.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";

describe("versions and grants together (review round 2, granttest F3 and F5)", () => {
	/** What the admission says, for every principal: denied, or allowed with `granted`. */
	const Gate = local("test.gate", {
		version: 1,
		params: {},
		members: { mode: str(), set: method(str()) },
	});
	const Tick = obj({ y: int() });
	/** v1: a plain `s`, an event `e0` its tick `ticker` gives; v2 adds `t` and changes `e0`, refused to v1's consumers. */
	const V1 = remote("test.versioned", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { s: str() },
		events: { e0: Tick },
		ticks: { ticker: { gives: ["e0"] } },
	});
	const V2 = evolve(V1, (e) => e.addState("t", str()).event("e0", obj({ y: str() })));

	/** The gate's plugin, loaded once: the versioned provider's reloads keep its mode. */
	const gate = defineFacet<TestPrincipal>((h) =>
		h.serve(Gate, (_, self) => {
			const mode = self.writable("e0");
			return {
				mode: self.derive([mode], ([value]) => value),
				set: async (next) => {
					mode.set(next);
					return null;
				},
			};
		}),
	);
	const admit: Admit<typeof V1, TestPrincipal> = (_params, _principal, self) =>
		self.derive([self.get(Gate, {}).mode], ([mode]) =>
			mode === "deny" ? deny("no access") : allow({ granted: mode === "e0" ? (["ticker"] as const) : [] }),
		);
	/** How v2 serves v1's `e0`: refused, mapped; `slow`: its objects open a native that takes a few milliseconds. */
	type Serving = { readonly e0: "refuse" | "map"; readonly slow: boolean };
	/** `version`'s provider admitting by the gate (v2 accepting v1 with `e0` as `serving` says). */
	const facet = (version: 1 | 2, serving: Serving) =>
		defineFacet<TestPrincipal>((h) => {
			if (version === 1) {
				h.serve(V1, (_p, _principal, _admitted, self) => ({ s: constant("s"), e0: () => self.events() }), {
					admit,
				});
				return;
			}
			h.serve(
				V2,
				(_p, _principal, _admitted, self) => {
					if (serving.slow)
						self.open(
							() => new Promise((resolve) => setTimeout(resolve, 5)),
							() => {},
						);
					return { s: constant("s"), t: constant("t"), e0: () => self.events() };
				},
				{
					// The same decisions: v2's grantable names are v1's.
					admit: admit as unknown as Admit<typeof V2, TestPrincipal>,
					accepts: { 1: { events: { e0: serving.e0 === "refuse" ? "refuse" : ({ y }) => ({ y: y.length }) } } },
				},
			);
		});
	/** The server's plugins: the gate and `version`'s provider (v2 refusing v1's `e0` unless `serving` says else). */
	const plugins = (version: 1 | 2, serving: Serving = { e0: "refuse", slow: false }) => [
		{ name: "@test/gate", facet: gate },
		{ name: "@test/app", facet: facet(version, serving) },
	];

	/** A reference's state, shortly: its kind, and the cause's kind and code when failed. */
	const shown = (ref: { readonly state: { readonly value: RefState } }) => {
		const state = ref.state.value;
		return state.kind === "failed" ? `failed ${state.cause.kind} ${state.cause.error.code}` : state.kind;
	};

	for (const where of ["on its host", "over a link"] as const) {
		it(`a denied holder of a version the provider no longer binds waits contract_mismatch (F3, ${where})`, async () => {
			const { server, client } = await linked(() => {});
			await server.reload(plugins(2), context);
			await (await server.get(Gate, {}, context)).set("deny", context);
			const holder = where === "on its host" ? server : client;
			const ref = holder.hold(V2, {}, context);
			await waitFor(() => expect(shown(ref)).toBe("failed denied forbidden"));
			await server.reload(plugins(1), context);
			await flushed();
			expect(shown(ref)).toBe("failed waiting contract_mismatch");
			await client.close(context);
			await server.close(context);
		});

		for (const slow of [false, true]) {
			const opening = slow ? ", slow to open" : "";
			it(`a denied holder waits contract_mismatch once a reload refuses its version a member (G1${opening}, ${where})`, async () => {
				const { server, client } = await linked(() => {});
				await server.reload(plugins(2, { e0: "map", slow }), context);
				const holder = where === "on its host" ? server : client;
				const ref = holder.hold(V1, {}, context);
				await waitFor(() => expect(shown(ref)).toBe("live"));
				await (await server.get(Gate, {}, context)).set("deny", context);
				await waitFor(() => expect(shown(ref)).toBe("failed denied forbidden"));
				// The provider refuses v1 a member now: the denial is no answer for its holder, as for a fresh hold.
				await server.reload(plugins(2, { e0: "refuse", slow }), context);
				await waitFor(() => expect(shown(ref)).toBe("failed waiting contract_mismatch"));
				const fresh = holder.hold(V1, {}, context);
				await waitFor(() => expect(shown(fresh)).toBe("failed waiting contract_mismatch"));
				await client.close(context);
				await server.close(context);
			});
		}

		it(`a fresh holder refused a member waits contract_mismatch on a denied object (final check, Astra 3, ${where})`, async () => {
			const { server, client } = await linked(() => {});
			await server.reload(plugins(2), context);
			await (await server.get(Gate, {}, context)).set("deny", context);
			const holder = where === "on its host" ? server : client;
			const current = holder.hold(V2, {}, context);
			await waitFor(() => expect(shown(current)).toBe("failed denied forbidden"));
			// Refusals are static per provider and version: the denial is no answer for v1.
			const older = holder.hold(V1, {}, context);
			await waitFor(() => expect(shown(older)).toBe("failed waiting contract_mismatch"));
			await client.close(context);
			await server.close(context);
		});

		it(`a holder refused a grantable member waits for a publication, granted it or not (F5, static: (B), ${where})`, async () => {
			const { server, client } = await linked(() => {});
			await server.reload(plugins(2), context);
			const holder = where === "on its host" ? server : client;
			const ref = holder.hold(V1, {}, context);
			await waitFor(() => expect(shown(ref)).toBe("failed waiting contract_mismatch"));
			// Refusals are static per provider and version: the grant going changes nothing for it.
			await (await server.get(Gate, {}, context)).set("none", context);
			await delivered();
			expect(shown(ref)).toBe("failed waiting contract_mismatch");
			// A publication whose provider takes v1 as it is binds it.
			await server.reload(plugins(1), context);
			await waitFor(() => expect(shown(ref)).toBe("live"));
			// Bound, granted nothing: the gate says none.
			expect([[...ref.granted], ref.e0]).toEqual([[], undefined]);
			await client.close(context);
			await server.close(context);
		});
	}
});

describe("a version refused while its object lives (review round 3, Astra 1, 3 and 4)", () => {
	const holding = instancesOf(ChordObject, "hold");

	it("a call that waited at the reload's gate does not run when the new code refuses its version", async () => {
		const V1 = local("test.gated", {
			version: 1,
			params: {},
			members: { title: str(), work: method(), act: method(undefined, str()) },
		});
		const V2 = evolve(V1, (e) => e.removeState("title"));
		const gate = Promise.withResolvers<void>();
		const ran = vi.fn(async () => "new");
		const v1 = defineFacet((h) =>
			h.serve(V1, () => ({
				title: constant("x"),
				work: async () => {
					await gate.promise;
					return null;
				},
				act: async () => "old",
			})),
		);
		const v2 = defineFacet((h) =>
			h.serve(V2, () => ({ work: async () => null, act: ran }), { accepts: { 1: { state: { title: "refuse" } } } }),
		);
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "test", facet: v1 }], context);
		const ref = await host.get(V1, {}, context);
		// A call of v1 holds the restart's old attempt open; one made meanwhile waits at the gate.
		const working = ref.work(context);
		await flushed();
		const reloading = host.reload([{ name: "test", facet: v2 }], context);
		await waitFor(() => expect(holding.at(-1)!.deref()!.openOldAttempt).toBeDefined());
		expect(ref.state.value.kind).toBe("live");
		const acting = rejection(ref.act(context));
		await flushed();
		gate.resolve();
		await working;
		await reloading;
		await waitFor(() => expect(ref.state.value.kind).toBe("failed"));
		expect([await acting, ran.mock.calls.length]).toEqual([
			expect.objectContaining({ code: "contract_mismatch" }),
			0,
		]);
		await host.close(context);
	});

	it("shows one state while its refusal stands: two snapshots are the same object", async () => {
		const V1 = local("test.stable", { version: 1, params: {}, members: { x: str() } });
		const V2 = evolve(V1, (e) => e.removeState("x"));
		const host = createHost({ onError: () => {} });
		const facet = defineFacet((h) => h.serve(V2, () => ({}), { accepts: { 1: { state: { x: "refuse" } } } }));
		await host.load([{ name: "test", facet }], context);
		const older = host.hold(V1, {}, context);
		await waitFor(() => expect(older.state.value.kind).toBe("failed"));
		const store = watchStore(older.state);
		expect(Object.is(store.snapshot(), store.snapshot())).toBe(true);
		await host.close(context);
	});

	it("a denied object whose holders a reload unbound for their version ends once the last is gone", async () => {
		const V1 = remote("test.denied-versions", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			ticks: { x: { label: tickLabel("x") } },
		});
		const V2 = evolve(V1, (e) => e.addState("v", str()));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const denying = { admit: () => constant(deny("no")) };
		const two = defineFacet((h) => h.serve(V2, () => ({ v: constant("two") }), denying));
		const one = defineFacet((h) => h.serve(V1, () => ({}), denying));
		await host.load([{ name: "test", facet: two }], context);
		const ref = host.hold(V2, {}, context);
		await waitFor(() => expect(ref.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } }));
		const object = holding.at(-1)!.deref()!;
		await host.reload([{ name: "test", facet: one }], context);
		await waitFor(() => expect(ref.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } }));
		ref.release();
		await flushed();
		expect(object.state.kind).toBe("ended");
		await host.close(context);
	});
});

const IdentityV1 = remote("test.ticks", {
	version: 1,
	params: {},
	hostAddress: Server,
	state: { s1: str() },
	events: { e0: obj({ y: int() }) },
	ticks: { reader: { gives: ["s1"] } },
});
const IdentityV2 = evolve(IdentityV1, (e) => e.event("e0", obj({ y: str() })));
const IDENTITY_REFUSED = 'failed: test.ticks v1: member "e0" is refused by its provider';

/** The server's plugin: `V2` accepting v1 with `e0` refused; `text` makes each load another instance. */
const identityPlugins = (text: string) => [
	{
		name: "test",
		facet: defineFacet<TestPrincipal>((h) =>
			h.serve(IdentityV2, (_p, _principal, _admitted, self) => ({ s1: () => constant(text), e0: self.events() }), {
				admit: () => constant(allow({ granted: ["reader"] })),
				accepts: { 1: { events: { e0: "refuse" } } },
			}),
		),
	},
];

describe("a holder refused at its version: one state, refused once per reload (review round 2, Fable)", () => {
	for (const where of ["on its host", "over a link"] as const) {
		it(`reads one state object, and is refused at most once more when the next instance refuses it the same (${where})`, async () => {
			const { server, client } = await linked(() => {});
			await server.reload(identityPlugins("a"), context);
			const older = (where === "on its host" ? server : client).hold(IdentityV1, {}, context);
			await waitFor(async () => expect(await (() => older.state.value.kind)()).toBe("failed"));
			// A native watch compares states by identity (`ref-state.ts`), as React's external store does.
			expect(older.state.value).toBe(older.state.value);
			const states = statesOf(await older.state.watch(context));
			await flushed();
			const before = states.length;
			await server.reload(identityPlugins("b"), context);
			await flushed();
			await flushed();
			// It waits unbound and is placed again by the reload: on its host refused at once, the same state (no frame);
			// over a link its hold is placed again as main had it (`loading`, then the same refusal).
			expect(states.slice(before)).toEqual(where === "on its host" ? [] : ["loading", IDENTITY_REFUSED]);
			expect(older.state.value).toMatchObject({ cause: { error: { message: IDENTITY_REFUSED.slice(8) } } });
			await client.close(context);
			await server.close(context);
		});
	}
});

describe("a holder refused a member (review round 2, Sol)", () => {
	it("keeps the same state snapshot while an accepted version is refused a member", async () => {
		const V1 = remote("test.stable-refusal", {
			version: 1,
			params: {},
			hostAddress: Server,
			events: { e: str() },
			ticks: { listener: { gives: ["e"] } },
		});
		const V2 = evolve(V1, (edit) => edit.event("e", obj({ text: str() })));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		try {
			await host.load(
				[
					{
						name: "test",
						facet: defineFacet((h) => {
							h.serve(V2, (_, _principal, _admitted, self) => ({ e: () => self.events() }), {
								admit: () => constant(allow({ granted: ["listener"] })),
								accepts: { 1: { events: { e: "refuse" } } },
							});
						}),
					},
				],
				context,
			);
			const held = host.hold(V1, {}, context);
			await waitFor(async () =>
				expect(await (() => held.state.value)()).toMatchObject({ kind: "failed", cause: { kind: "waiting" } }),
			);
			const first = held.state.value;
			expect(held.state.value === first).toBe(true);
		} finally {
			await host.close(context);
		}
	});

	it("does not run a call parked at a reload gate when the successor refuses the caller’s binding", async () => {
		const V1 = remote("test.gated-refusal", {
			version: 1,
			params: {},
			hostAddress: Server,
			events: { e: str() },
			methods: { drain: method(), run: method() },
		});
		const V2 = evolve(V1, (edit) => edit.event("e", obj({ text: str() })));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const unblock = Promise.withResolvers<void>();
		let called = 0;
		const old = defineFacet((h) =>
			h.serve(V1, (_, _principal, self) => ({
				e: self.events(),
				drain: async () => {
					await unblock.promise;
					return null;
				},
				run: async () => null,
			})),
		);
		const next = defineFacet((h) =>
			h.serve(
				V2,
				(_, _principal, self) => ({
					e: self.events(),
					drain: async () => null,
					run: async () => {
						called++;
						return null;
					},
				}),
				{ accepts: { 1: { events: { e: "refuse" } } } },
			),
		);
		try {
			await host.load([{ name: "test", facet: old }], context);
			const held = await host.get(V1, {}, context);
			const running = held.drain(context);
			await host.reload([{ name: "test", facet: next }], context);
			expect(held.state.value.kind).toBe("live");
			const parked = held.run(context).then(
				(value) => ({ value }),
				(error: unknown) => ({ error }),
			);
			unblock.resolve();
			await running;
			await expect(parked).resolves.toMatchObject({ error: { code: "contract_mismatch" } });
			expect(called).toBe(0);
		} finally {
			unblock.resolve();
			await host.close(context);
		}
	});

	it("tells the local watcher and peer what a refused binding shows while its successor opens", async () => {
		const V1 = remote("test.loading-refusal", { version: 1, params: {}, hostAddress: Server, events: { e: str() } });
		const V2 = evolve(V1, (edit) => edit.event("e", obj({ text: str() })));
		const { client, server } = await linked((h) =>
			h.serve(V2, (_, _principal, self) => ({ e: self.events() }), {
				accepts: { 1: { events: { e: "refuse" } } },
			}),
		);
		const open = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		try {
			const sameHost = server.hold(V1, {}, context);
			const peer = client.hold(V1, {}, context);
			await waitFor(async () =>
				expect(await (() => [sameHost.state.value.kind, peer.state.value.kind])()).toEqual(["failed", "failed"]),
			);
			const watch = await sameHost.state.watch(context);
			const seen: string[] = [];
			watch.start(async (call) => {
				if (call.kind === "value") seen.push(call.value.kind);
			});
			await server.reload(
				[
					{
						name: "@test/notes",
						facet: defineFacet((h) => {
							h.serve(
								V2,
								(_, _principal, self) => {
									self.open(
										async () => {
											started.resolve();
											await open.promise;
										},
										() => {},
									);
									return { e: self.events() };
								},
								{ accepts: { 1: { events: { e: "refuse" } } } },
							);
						}),
					},
				],
				context,
			);
			await started.promise;
			await flushed();
			expect([peer.state.value.kind, seen.at(-1) ?? "failed"]).toEqual([
				sameHost.state.value.kind,
				sameHost.state.value.kind,
			]);
		} finally {
			open.resolve();
			await client.close(context);
			await server.close(context);
		}
	});

	it("a holder refused by an instance gains no last value when that instance fails", async () => {
		const V1 = remote("test.refused-failure", {
			version: 1,
			params: {},
			hostAddress: Server,
			state: { text: str() },
			events: { e: str() },
		});
		const V2 = evolve(V1, (edit) => edit.event("e", obj({ text: str() })));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		let followed: FollowObserver<string> | undefined;
		try {
			await host.load(
				[
					{
						name: "test",
						facet: defineFacet((h) =>
							h.serve(
								V2,
								(_, _principal, self) => ({
									text: self.follow(async (observer: FollowObserver<string>) => {
										followed = observer;
										return { value: "current", detach: () => {} };
									}),
									e: self.events(),
								}),
								{ accepts: { 1: { events: { e: "refuse" } } } },
							),
						),
					},
				],
				context,
			);
			const current = await host.get(V2, {}, context);
			expect(current.text.value).toBe("current");
			const old = host.hold(V1, {}, context);
			expect(() => old.text.value).toThrow();
			followed!.end({ kind: "failed", error: new Error("runtime ended") });
			await flushed();
			// Refused, it waits unbound: the object's failure is not its own, and it took no value from that instance.
			expect(old.state.value).toMatchObject({ kind: "failed" });
			expect(() => old.text.value).toThrow();
		} finally {
			await host.close(context);
		}
	});

	it("ends a denied object when its last holder leaves for version mismatch", async () => {
		const Check = local("test.admission-check", { version: 1, params: { id: str() }, members: { ready: str() } });
		const V1 = remote("test.denied-removal", {
			version: 1,
			params: {},
			hostAddress: Server,
			ticks: { write: { label: tickLabel("write") } },
		});
		const V2 = evolve(V1, (edit) => edit.addState("extra", str()));
		const host = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		let closed = 0;
		const dependency = defineFacet((h) => {
			h.serve(Check, (_, self) => {
				self.open(
					async () => null,
					() => {
						closed++;
					},
				);
				return { ready: constant("ready") };
			});
		});
		const withV2 = defineFacet((h) =>
			h.serve(V2, () => ({ extra: constant("extra") }), {
				admit: (_, _principal, self) =>
					self.derive([self.get(Check, { id: "one" }).ready], () => deny("no access")),
			}),
		);
		const withV1 = defineFacet((h) =>
			h.serve(V1, () => ({}), {
				admit: (_, _principal, self) =>
					self.derive([self.get(Check, { id: "one" }).ready], () => deny("no access")),
			}),
		);
		try {
			await host.load(
				[
					{ name: "dependency", facet: dependency },
					{ name: "provider", facet: withV2 },
				],
				context,
			);
			const held = host.hold(V2, {}, context);
			await waitFor(async () =>
				expect(await (() => held.state.value)()).toMatchObject({ kind: "failed", cause: { kind: "denied" } }),
			);
			await host.reload(
				[
					{ name: "dependency", facet: dependency },
					{ name: "provider", facet: withV1 },
				],
				context,
			);
			await expect
				.poll(() => held.state.value)
				.toMatchObject({ kind: "failed", cause: { kind: "waiting", error: { code: "contract_mismatch" } } });
			await waitFor(async () => expect(await (() => closed)()).toBe(1));
		} finally {
			await host.close(context);
		}
	});
});
