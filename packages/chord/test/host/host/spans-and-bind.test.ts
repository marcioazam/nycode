// A Host's spans and their principal, and remote references sharing one wire hold.

import { InMemoryTelemetryContext, type SpanAttributes } from "@nycode/telemetry";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../src/context/index.ts";
import { type Address, hostKind, int, local, method, remote, str } from "../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { constant } from "../../../src/state/index.ts";
import { Server, Session, type TestPrincipal } from "../../support/hosts.ts";
import {
	assertGranted,
	bindHold,
	linked,
	NOTES_EDITS,
	Notes,
	PlacedNotes,
	type RawPeer,
	rawParent,
	rawProvider,
	relayed,
	serveNotes,
	testCodec,
	transported,
} from "../../support/links.ts";
import { Info } from "./host-test-support.ts";

describe("who a span was for (principalAttributes)", () => {
	const Echo = local("app.echo", { version: 1, params: {}, members: { echo: method(str(), str()) } });

	/** A host acting as `{ kind: "user", id: "u1", name: "Ada" }` serving `Echo`, recording to `telemetry`. */
	async function host(
		telemetry: InMemoryTelemetryContext,
		principalAttributes?: (p: { kind: string }) => Readonly<SpanAttributes>,
	) {
		const made = createHost({
			principal: { kind: "user", id: "u1", name: "Ada" },
			telemetry,
			...(principalAttributes === undefined ? {} : { principalAttributes }),
			onError: () => {},
		});
		await made.load(
			[{ name: "@test/echo", facet: defineFacet((h) => h.serve(Echo, () => ({ echo: async (text) => text }))) }],
			context,
		);
		const echo = await made.get(Echo, {}, context);
		await telemetry.startSpan({ name: "work" }, (span) => echo.echo("hi", withTelemetry(span, context)));
		return telemetry.getSpans().find(({ name }) => name === "chord.method")!.attributes;
	}

	it("records a method's principal key as `chord.principal` by default", async () => {
		expect(await host(new InMemoryTelemetryContext())).toMatchObject({
			"chord.principal": '{"id":"u1","kind":"user","name":"Ada"}',
		});
	});

	it("records the hook's attributes in its place, called once per recorded span", async () => {
		const hook = vi.fn((principal: { kind: string }) => ({ "chord.principal": principal.kind, "user.name": "Ada" }));
		const attributes = await host(new InMemoryTelemetryContext(), hook);
		expect(attributes).toMatchObject({ "chord.principal": "user", "user.name": "Ada" });
		expect(hook).toHaveBeenCalledTimes(1);
	});

	it("records nothing of the principal when the hook returns {}", async () => {
		const attributes = await host(new InMemoryTelemetryContext(), () => ({}));
		expect(Object.keys(attributes).filter((key) => key === "chord.principal" || key === "user.name")).toEqual([]);
		expect(attributes).toMatchObject({ "principal.kind": "user" });
	});

	it("never calls the hook when nothing records (the NOOP adapter)", async () => {
		const hook = vi.fn(() => ({ "chord.principal": "x" }));
		const silent = createHost({ principal: { kind: "user" }, principalAttributes: hook, onError: () => {} });
		await silent.load(
			[{ name: "@test/echo", facet: defineFacet((h) => h.serve(Echo, () => ({ echo: async (text) => text }))) }],
			context,
		);
		await (await silent.get(Echo, {}, context)).echo("hi", context);
		expect(hook).not.toHaveBeenCalled();
	});

	it("records a call span's principal: whom its reference acts for", async () => {
		const Greeter = remote("app.greeter", {
			version: 1,
			params: {},
			hostAddress: () => hostKind("server")(),
			methods: { greet: method(str(), str()) },
		});
		const server = createHost<{ kind: string; id?: string }>({
			address: hostKind("server")(),
			principal: { kind: "server" },
			onError: () => {},
		});
		await server.load(
			[
				{
					name: "@test/greeter",
					facet: defineFacet((h) => h.serve(Greeter, () => ({ greet: async (name) => `hi ${name}` }))),
				},
			],
			context,
		);
		const telemetry = new InMemoryTelemetryContext();
		const client = createHost<{ kind: string; id?: string }>({
			principal: { kind: "user", id: "u1" },
			telemetry,
			principalAttributes: (principal) => ({ "chord.principal": `${principal.kind}:${principal.id}` }),
			onError: () => {},
		});
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "user", id: "u1" } }, context);
		client.connect(b, { principal: { kind: "server" } }, context);
		const greeter = await client.get(Greeter, {}, context);
		await telemetry.startSpan({ name: "click" }, (span) => greeter.greet("Ada", withTelemetry(span, context)));
		const call = telemetry.getSpans().find(({ name }) => name === "chord.call")!;
		expect(call.attributes).toMatchObject({ "chord.principal": "user:u1" });
	});
});

describe("the host's spans (slice 9)", () => {
	it("traces load under its caller's span: plugins given and left out; host-lifetime activations link to it", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const host = createHost({ telemetry, onError: () => {} });
		const ok = defineFacet((h) => h.serve(Info, () => ({ title: constant("t") })));
		const failing = defineFacet(() => {
			throw new Error("setup");
		});
		await telemetry.startSpan({ name: "start" }, (span) =>
			host.load(
				[
					{ name: "@test/ok", facet: ok },
					{ name: "@test/failing", facet: failing },
				],
				withTelemetry(span, context),
			),
		);
		const spans = telemetry.getSpans();
		const load = spans.find(({ name }) => name === "chord.load")!;
		expect(load.parentId).toBe(spans.find(({ name }) => name === "start")!.id);
		expect(load.attributes).toEqual({ "chord.host": "client", plugins: 2, failed: 1 });
		const activation = spans.find(({ name }) => name === "chord.activate")!;
		expect(activation.links.map(({ context: carrier }) => carrier)).toEqual([load.context]);
	});

	it("traces a reload with one event per object's fate", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const host = createHost({ telemetry, onError: () => {} });
		const facet = (title: string) => defineFacet((h) => h.serve(Info, () => ({ title: constant(title) })));
		await host.load([{ name: "@test/app", facet: facet("a") }], context);
		await telemetry.startSpan({ name: "apply" }, (span) =>
			host.reload([{ name: "@test/app", facet: facet("b") }], withTelemetry(span, context)),
		);
		const reload = telemetry.getSpans().find(({ name }) => name === "chord.reload")!;
		expect(reload.attributes).toEqual({
			"chord.host": "client",
			plugins: 1,
			added: 0,
			changed: 1,
			removed: 0,
			failed: 0,
			fates: 1,
		});
		expect(reload.events).toEqual([
			{ name: "chord.reload.fate", attributes: { object: "app.info", fate: "restarted" } },
		]);
	});

	it("counts the cost counters of its links' and roots' work on its adapter, under contexts without a span (review L6)", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const { server, client } = await linked((h) => void serveNotes(h), { telemetry });
		const notes = await client.get(Notes, { session: "S1" }, context);
		assertGranted(notes, NOTES_EDITS);
		await notes.add({ text: "a" }, context);
		await server.root(async (ctx) => (await ctx.get(Notes, { session: "S1" })).release(), context);
		const counted = new Set(telemetry.getMetrics().map(({ name }) => name));
		expect(counted).toContain("chord.link.checks");
		expect(counted).toContain("chord.data.validations");
		expect(counted).toContain("chord.link.encodes");
	});

	it("records a revocation's count after it under the caller's span", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const host = createHost<TestPrincipal, string>({
			address: Server(),
			principal: { kind: "server" },
			telemetry,
			revokedBy: (principal) => (principal.kind === "guest" ? [principal.session] : []),
			onError: () => {},
		});
		await host.load([], context);
		const [a] = memoryLinkPair();
		host.accept(a, { principal: { kind: "guest", session: "S1" } }, context);
		await telemetry.startSpan({ name: "admin" }, (span) => host.revoke("S1", withTelemetry(span, context)));
		const revoke = telemetry.getSpans().find(({ name }) => name === "chord.revoke")!;
		expect(revoke.attributes).toEqual({ "chord.host": "server", count: 1 });
		host.revoke("S1", context);
		expect(telemetry.getSpans().filter(({ name }) => name === "chord.revoke")).toHaveLength(1);
	});
});

describe('bind: remote references sharing one wire hold (decision "References share one wire hold")', () => {
	/** How many holds `peer` got since the last count (taken out). */
	const holdsAt = async (peer: RawPeer): Promise<number> => {
		await transported();
		const count = peer.received.filter((message) => message.kind === "hold").length;
		peer.received.splice(0, peer.received.length, ...peer.received.filter((message) => message.kind !== "hold"));
		return count;
	};
	const keyed = (version: number, members: Record<string, ReturnType<typeof int>>, address: () => Address) =>
		remote("app.keyed", {
			version,
			params: { a: str(), b: str() },
			hostAddress: address,
			state: members,
			methods: {},
		});

	it("one hold per type, version, fingerprint, params and placed address; escaped parts never collide", async () => {
		const { client, peer } = await rawProvider();
		const Keyed = keyed(1, { n: int() }, () => Server());
		const params = { a: "x", b: "y" };
		client.hold(Keyed, params, context);
		client.hold(Keyed, { ...params }, context);
		expect(await holdsAt(peer)).toBe(1);
		// Another version, another fingerprint, another address (`hostAddress` is not in the fingerprint): one each.
		client.hold(
			keyed(2, { n: int() }, () => Server()),
			params,
			context,
		);
		client.hold(
			keyed(1, { m: int() }, () => Server()),
			params,
			context,
		);
		const Elsewhere = keyed(1, { n: int() }, () => Session({ id: "elsewhere" }));
		expect(Elsewhere.fingerprint).toBe(Keyed.fingerprint);
		client.hold(Elsewhere, params, context);
		expect(await holdsAt(peer)).toBe(3);
		// Separators, backslashes and NUL moved between params: all apart.
		const split = [
			{ a: "x|", b: "y" },
			{ a: "x", b: "|y" },
			{ a: "x\\", b: "y" },
			{ a: "x", b: "\\y" },
			{ a: "x\u0000", b: "y" },
			{ a: "x", b: "\u0000y" },
		];
		for (const each of split) client.hold(Keyed, each, context);
		expect(await holdsAt(peer)).toBe(split.length);
	});

	it("one hold per caller: equal principal JSON shares, another field order, another principal or none holds anew", async () => {
		const { client, peer } = await rawProvider();
		const open = Promise.withResolvers<void>();
		const holding: Promise<unknown>[] = [];
		const as = (principal: TestPrincipal | undefined): void =>
			void holding.push(
				client.root(
					async (ctx) => {
						ctx.get(Notes, { session: "S1" }).catch(() => {});
						await open.promise;
					},
					context,
					{ principal },
				),
			);
		as({ kind: "guest", session: "S1" });
		as({ kind: "guest", session: "S1" });
		expect(await holdsAt(peer)).toBe(1);
		// Field order is part of the principal's JSON as the wire carries it.
		as({ session: "S1", kind: "guest" } as TestPrincipal);
		as({ kind: "guest", session: "S2" });
		as(undefined);
		expect(await holdsAt(peer)).toBe(3);
		open.resolve();
		await Promise.all(holding);
	});

	it("one hold per caller's incarnation: ctx.get for two calls of one tab shares, for another tab's holds anew", async () => {
		const Opener = remote("app.opener", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: {},
			methods: { open: method(undefined, int()) },
		});
		const gate = Promise.withResolvers<void>();
		const { tab, server, workers } = await relayed({
			server: (h) =>
				h.serve(Opener, () => ({
					open: async (ctx) => {
						await ctx.get(PlacedNotes, { session: "S1" });
						await gate.promise;
						return 1;
					},
				})),
		});
		const other = createHost<TestPrincipal>({ onError: () => {} });
		await other.load([], context);
		const [near, far] = memoryLinkPair();
		server.accept(near, { principal: { kind: "owner" }, codec: testCodec() }, context);
		other.connect(far, { principal: { kind: "server" }, codec: testCodec() }, context);
		const opener = (await tab.get(Opener, {}, context)) as unknown as { open(context: unknown): Promise<number> };
		const another = (await other.get(Opener, {}, context)) as unknown as typeof opener;
		const calls = [opener.open(context), opener.open(context)];
		await transported();
		await transported();
		const worker = workers.get("session|S1")!;
		expect(worker.activity.value.references).toBe(1);
		calls.push(another.open(context));
		await transported();
		await transported();
		expect(worker.activity.value.references).toBe(2);
		gate.resolve();
		expect(await Promise.all(calls)).toEqual([1, 1, 1]);
		await Promise.all([tab.close(context), other.close(context)]);
	});

	it("self.get references hold on their own: while activating, once live, and on a re-hold", async () => {
		const User = local("app.notes-user", { version: 1, params: {}, members: { count: int() } });
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load(
			[
				{
					name: "@test/user",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(User, (_, self) => {
							const notes = self.get(Notes, { session: "S1" });
							return { count: self.derive([notes.count], ([count]) => count) };
						}),
					),
				},
			],
			context,
		);
		const peer = await rawParent(client);
		const shared = client.hold(Notes, { session: "S1" }, context);
		const user = client.hold(User, {}, context);
		const holds = [await peer.next("hold"), await peer.next("hold")];
		for (const { hold } of holds) bindHold(peer, hold);
		await transported();
		expect([shared.state.value.kind, user.state.value.kind]).toEqual(["live", "live"]);
		// A reference made now joins the host's own hold, not the dependent's.
		client.hold(Notes, { session: "S1" }, context);
		expect(await holdsAt(peer)).toBe(0);
		peer.close();
		await transported();
		const next = await rawParent(client);
		expect(await holdsAt(next)).toBe(2);
		await client.close(context);
	});

	it("a relay forwards two downstream holds of the same key as two upstream holds", async () => {
		const { tab, server, workers } = await relayed();
		const other = createHost<TestPrincipal>({ onError: () => {} });
		await other.load([], context);
		const [near, far] = memoryLinkPair();
		server.accept(near, { principal: { kind: "owner" }, codec: testCodec() }, context);
		other.connect(far, { principal: { kind: "server" }, codec: testCodec() }, context);
		await tab.get(PlacedNotes, { session: "S1" }, context);
		await tab.get(PlacedNotes, { session: "S1" }, context);
		await other.get(PlacedNotes, { session: "S1" }, context);
		const worker = workers.get("session|S1")!;
		await transported();
		expect(worker.activity.value.references).toBe(2);
		await Promise.all([tab.close(context), other.close(context)]);
	});

	it("revocation ends every reference sharing a hold, and the next one holds anew", async () => {
		const client = createHost<TestPrincipal>({
			revokedBy: (principal) => (principal.kind === "guest" ? [principal.session] : []),
			onError: () => {},
		});
		await client.load([], context);
		const peer = await rawParent(client);
		const open = Promise.withResolvers<void>();
		const ended: string[] = [];
		const guest: TestPrincipal = { kind: "guest", session: "S1" };
		const scope = (name: string) =>
			client
				.root(
					async (ctx) => {
						const notes = await ctx.get(Notes, { session: "S1" });
						void notes.state
							.watch(context)
							.then((watch) => watch.closed)
							.then(() => void ended.push(name));
						await open.promise;
					},
					context,
					{ principal: guest },
				)
				.catch(() => {});
		const scopes = [scope("a")];
		bindHold(peer, (await peer.next("hold")).hold);
		scopes.push(scope("b"));
		await transported();
		expect(await holdsAt(peer)).toBe(0);
		client.revoke("S1", context);
		await transported();
		expect([ended.sort(), peer.kinds().filter((kind) => kind === "release")]).toEqual([["a", "b"], ["release"]]);
		void scope("c");
		expect(await holdsAt(peer)).toBe(1);
		open.resolve();
		await Promise.all(scopes);
		await client.close(context);
	});
});
