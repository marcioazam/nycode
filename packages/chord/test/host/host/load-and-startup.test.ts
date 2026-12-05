// Loading a Host: the start barrier, startup across hosts and a load whose setup throws.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, local, remote, str } from "../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { jsonPart } from "../../../src/link/internal.ts";
import { defineRegistry } from "../../../src/registries/index.ts";
import { constant } from "../../../src/state/index.ts";
import { loaded, Server, Session, type TestPrincipal } from "../../support/hosts.ts";
import { Notes, PlacedNotes, RawPeer, relayed, serveNotes, testCodec, transported } from "../../support/links.ts";
import { failures, fakeTimers, flushed } from "../../support/observation.ts";
import { Counter, Info, noErrors, Page } from "./host-test-support.ts";

describe("load", () => {
	it("runs every setup and activates the types with empty params before it resolves", async () => {
		const factories = { info: vi.fn(() => ({ title: constant("t") })), page: vi.fn() };
		const facet = defineFacet((host) => {
			host.serve(Info, factories.info);
			host.serve(Page, factories.page);
		});
		const host = createHost(noErrors);
		await host.load([{ name: "@app/info", facet }], context);
		expect(factories.info).toHaveBeenCalledTimes(1);
		expect(factories.page).not.toHaveBeenCalled();
		await host.close(context);
	});

	it("leaves out and reports duplicate plugin names and double serves (the later); refuses a second load", async () => {
		const empty = defineFacet(() => {});
		const info = defineFacet((host) => host.serve(Info, () => ({ title: constant("t") })));
		const loaded = async (facets: { readonly name: string; readonly facet: typeof empty }[]) => {
			const host = createHost(noErrors);
			const { failed } = await host.load(facets, context);
			await host.close(context);
			return failed.map(({ plugin, error }) => [plugin, (error as Error).message]);
		};
		const twice = [
			{ name: "a", facet: empty },
			{ name: "a", facet: empty },
		];
		expect(await loaded(twice)).toEqual([["a", 'plugin "a" is loaded twice']]);
		const throwing = defineFacet(() => {
			throw new Error("first failed");
		});
		// The first one's setup failing does not make the second one's name free (Sol).
		const failing = createHost(noErrors);
		const report = await failing.load(
			[
				{ name: "a", facet: throwing },
				{ name: "a", facet: info },
			],
			context,
		);
		expect(report.failed.map(({ plugin, error }) => [plugin, (error as Error).message])).toEqual([
			["a", 'plugin "a": first failed'],
			["a", 'plugin "a" is loaded twice'],
		]);
		expect(failing.hold(Info, {}, context).state.value).toMatchObject({ kind: "failed" });
		await failing.close(context);
		const served = [
			{ name: "a", facet: info },
			{ name: "b", facet: info },
		];
		expect(await loaded(served)).toEqual([["b", 'plugin "b": app.info is served twice (plugin "a")']]);
		const host = createHost(noErrors);
		await host.load([], context);
		await expect(host.load([], context)).rejects.toThrow("load runs once per host");
	});

	it("throws for an invalid plugin name before it changes anything; the host loads afterwards (decision (d))", async () => {
		const empty = defineFacet(() => {});
		const info = defineFacet((h) => h.serve(Info, () => ({ title: constant("t") })));
		const host = createHost(noErrors);
		await expect(
			host.load(
				[
					{ name: "@app/info", facet: info },
					{ name: "tui:core", facet: empty },
				],
				context,
			),
		).rejects.toThrow('"tui:core" is not a valid plugin name');
		// Nothing was staged or published: the same host loads the fixed set.
		expect(await host.load([{ name: "@app/info", facet: info }], context)).toEqual({ failed: [] });
		expect(() => host.reload([{ name: "Bad Name", facet: empty }], context)).toThrow(
			'"Bad Name" is not a valid plugin name',
		);
		// The reload changed nothing: the loaded plugin still serves.
		expect((await host.get(Info, {}, context)).title.value).toBe("t");
		await host.close(context);
	});

	it("is called first: get, hold, registry and a root's ctx.get throw not_ready before it (decision (a))", async () => {
		const Names = defineRegistry<string, readonly string[]>("app.names", { version: 1 });
		const host = createHost(noErrors);
		const fix = "the host has not loaded; call host.load first (a host with nothing to load calls load([]))";
		await expect(host.get(Info, {}, context)).rejects.toMatchObject({
			code: "not_ready",
			message: `app.info: ${fix}`,
		});
		expect(() => host.hold(Info, {}, context)).toThrow(`app.info: ${fix}`);
		await expect(host.registry(Names, context)).rejects.toMatchObject({
			code: "not_ready",
			message: `registry app.names: ${fix}`,
		});
		await expect(host.root((ctx) => ctx.get(Info, {}), context)).rejects.toMatchObject({ code: "not_ready" });
		// A client with nothing to load calls `load([])`: then its requests wait as any does.
		await host.load([], context);
		expect(host.hold(Info, {}, context).state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		await host.close(context);
	});
});

describe("the start barrier", () => {
	fakeTimers();

	it("resolves once every host-lifetime object had its first outcome; a failed one is reported and retried", async () => {
		let attempts = 0;
		const { host, errors } = await loaded((h) => {
			h.serve(Info, () => ({ title: constant("t") }));
			h.serve(Counter, (_, self) => {
				const attempt = ++attempts;
				self.open(
					async () => {
						if (attempt === 1) throw new Error("offline");
						return null;
					},
					() => {},
				);
				return { count: constant(attempt), bump: async () => null };
			});
		});
		expect(failures(errors)).toEqual(["app.counter: transient"]);
		const counter = host.get(Counter, {}, context);
		await vi.advanceTimersByTimeAsync(1000);
		expect((await counter).count.value).toBe(2);
	});

	it("is not held by a hanging open: its attempt is abandoned at readyTimeout", async () => {
		const host = createHost({ ...noErrors, readyTimeout: 100 });
		const facet = defineFacet((h) =>
			h.serve(Info, (_, self) => {
				self.open(
					() => new Promise(() => {}),
					() => {},
				);
				return { title: constant("t") };
			}),
		);
		let done = false;
		void host.load([{ name: "a", facet }], context).then(() => {
			done = true;
		});
		await vi.advanceTimersByTimeAsync(99);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);
	});

	it("waits for a local blocker's first outcome: a host object parked on another one here (CodeMode → Harness)", async () => {
		const Harness = local("app.harness", { version: 1, params: {}, members: { n: int() } });
		const CodeMode = local("app.codemode", { version: 1, params: {}, members: { n: int() } });
		const opened = Promise.withResolvers<void>();
		const host = createHost(noErrors);
		const facet = defineFacet((h) => {
			h.serve(Harness, (_, self) => {
				self.open(
					() => opened.promise,
					() => {},
				);
				return { n: constant(1) };
			});
			h.serve(CodeMode, (_, self) => ({ n: self.get(Harness, {}).n }));
		});
		let done = false;
		const loading = host.load([{ name: "@app/core", facet }], context).then(() => {
			done = true;
		});
		await flushed();
		expect(done).toBe(false);
		opened.resolve();
		await loading;
		expect(host.hold(CodeMode, {}, context).state.value).toEqual({ kind: "live" });
	});

	it("ends its pass at a local blocker's own failure: the dependent parked failed { waiting } has its first outcome", async () => {
		const Harness = local("app.harness", { version: 1, params: {}, members: { n: int() } });
		const CodeMode = local("app.codemode", { version: 1, params: {}, members: { n: int() } });
		const { host, errors } = await loaded((h) => {
			h.serve(Harness, (_, self) => {
				self.open(
					async () => {
						throw new Error("offline");
					},
					() => {},
				);
				return { n: constant(1) };
			});
			h.serve(CodeMode, (_, self) => ({ n: self.get(Harness, {}).n }));
		});
		expect(failures(errors)).toEqual(["app.harness: transient"]);
		expect(host.hold(CodeMode, {}, context).state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { message: "waiting for app.harness: app.harness: offline" } },
		});
	});

	it("ends its pass at a remote blocker: a wait on another host is a first outcome", async () => {
		const CodeMode = local("app.codemode", { version: 1, params: {}, members: { n: int() } });
		const host = createHost<TestPrincipal>(noErrors);
		const [a, b] = memoryLinkPair();
		host.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
		const parent = new RawPeer(b);
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(CodeMode, (_, self) => ({ n: self.get(Notes, { session: "S1" }).count })),
		);
		await host.load([{ name: "@app/codemode", facet }], context);
		expect(await parent.next("hold")).toMatchObject({ type: Notes.name });
		expect(host.hold(CodeMode, {}, context).state.value).toEqual({ kind: "loading" });
	});

	it("is settled by host.close: an object of its cohort that ends before its first outcome settles it as ended", async () => {
		const host = createHost(noErrors);
		const facet = defineFacet((h) =>
			h.serve(Info, (_, self) => {
				self.open(
					() => new Promise(() => {}),
					() => {},
				);
				return { title: constant("t") };
			}),
		);
		let done = false;
		const loading = host.load([{ name: "a", facet }], context).then(() => {
			done = true;
		});
		await flushed();
		expect(done).toBe(false);
		await host.close(context);
		await loading;
		expect(done).toBe(true);
	});

	it("waits for a local blocker parked failed { waiting } on one still in its first attempt (fix round 1, Sol 4)", async () => {
		const Core = local("app.core", { version: 1, params: {}, members: { n: int() } });
		const Middle = local("app.middle", { version: 1, params: { id: int() }, members: { n: int() } });
		const Slow = local("app.slow", { version: 1, params: { id: int() }, members: { n: int() } });
		const Missing = local("app.missing", { version: 1, params: {}, members: { n: int() } });
		const gate = Promise.withResolvers<void>();
		const host = createHost(noErrors);
		const facet = defineFacet((h) => {
			h.serve(Slow, (_, self) => {
				self.open(
					() => gate.promise,
					() => {},
				);
				return { n: constant(1) };
			});
			h.serve(Middle, ({ id }, self) => {
				const slow = self.get(Slow, { id });
				self.get(Missing, {});
				return { n: slow.n };
			});
			h.serve(Core, (_, self) => ({ n: self.get(Middle, { id: 1 }).n }));
		});
		let done = false;
		const loading = host.load([{ name: "@app/core", facet }], context).then(() => {
			done = true;
		});
		await flushed();
		expect(host.hold(Middle, { id: 1 }, context).state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting" },
		});
		expect(done).toBe(false);
		gate.resolve();
		await loading;
		await host.close(context);
	});

	it("waits for it whichever it declares first (fix round 1, Astra 3)", async () => {
		const A = local("app.a", { version: 1, params: {}, members: {} });
		const B = local("app.b", { version: 1, params: { id: int() }, members: {} });
		const Slow = local("app.slow", { version: 1, params: { id: int() }, members: {} });
		const Missing = local("app.missing", { version: 1, params: {}, members: {} });
		const gate = Promise.withResolvers<void>();
		const host = createHost(noErrors);
		const facet = defineFacet((h) => {
			h.serve(A, (_, self) => {
				self.get(B, { id: 1 });
				return {};
			});
			h.serve(B, (_, self) => {
				self.get(Missing, {});
				self.get(Slow, { id: 1 });
				return {};
			});
			h.serve(Slow, (_, self) => {
				self.open(
					() => gate.promise,
					() => {},
				);
				return {};
			});
		});
		let done = false;
		const loading = host.load([{ name: "@app/a", facet }], context).then(() => {
			done = true;
		});
		await flushed();
		const premature = done;
		gate.resolve();
		await loading;
		await host.close(context);
		expect(premature).toBe(false);
	});
});

describe("startup across hosts (dependency model §6)", () => {
	// Timers never advance: nothing here may wait for a deadline.
	fakeTimers();

	/** On the server, waiting for a worker's `Agent`. */
	const Bootstrap = local("app.bootstrap", { version: 1, params: {}, members: { n: int() } });
	/** On worker S1, waiting for the server's `Catalog`. */
	const Agent = remote("app.agent", {
		version: 1,
		params: { session: str() },
		hostAddress: ({ session }) => Session({ id: session }),
		state: { n: int() },
	});
	const Catalog = remote("app.catalog", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { n: int() },
	});

	it("starts two hosts that would have deadlocked (Sol's probe): an acyclic graph needs no timeout", async () => {
		const { server, errors } = await relayed({
			server: (h) => {
				h.serve(Bootstrap, (_, self) => ({ n: self.get(Agent, { session: "S1" }).n }));
				h.serve(Catalog, () => ({ n: constant(7) }));
			},
			worker: (h) => {
				// The worker's own host object waits for the server's catalog during the worker's load.
				h.serve(Agent, (_params, _principal, self) => ({ n: self.get(Catalog, {}).n }));
			},
		});
		await transported();
		await transported();
		const bootstrap = server.hold(Bootstrap, {}, context);
		expect(bootstrap.state.value).toEqual({ kind: "live" });
		expect(bootstrap.n.value).toBe(7);
		expect([errors.server, errors.worker]).toEqual([[], []]);
	});

	it("places a hold arriving before the publication here, not over the parent", async () => {
		const worker = createHost<TestPrincipal>({
			address: Session({ id: "S1" }),
			principal: { kind: "worker", session: "S1" },
			...noErrors,
		});
		const [a, b] = memoryLinkPair();
		worker.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
		const parent = new RawPeer(b);
		const [c, d] = memoryLinkPair();
		worker.accept(c, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const child = new RawPeer(d);
		child.send({
			kind: "hold",
			hold: 0,
			type: PlacedNotes.name,
			version: PlacedNotes.version,
			fingerprint: PlacedNotes.fingerprint,
			params: jsonPart({ session: "S1" }),
			address: { kind: "session", params: { id: "S1" } },
		});
		await transported();
		await worker.load(
			[{ name: "@test/w", facet: defineFacet<TestPrincipal>((h) => serveNotes(h, PlacedNotes)) }],
			context,
		);
		expect((await child.next("bound")).holds[0]).toMatchObject({ hold: 0 });
		expect(parent.kinds()).toEqual(["hello"]);
	});

	it("wakes a parked chain over three hosts in order, its causes passed on (tab → worker → server)", async () => {
		const Chat = remote("app.chat", {
			version: 1,
			params: { session: str() },
			hostAddress: ({ session }) => Session({ id: session }),
			state: { n: int() },
		});
		const order: string[] = [];
		let catalogs = 0;
		const { tab } = await relayed({
			server: (h) =>
				h.serve(Catalog, (_params, _principal, self) => {
					const attempt = ++catalogs;
					self.open(
						async () => {
							if (attempt === 1) throw new Error("offline");
						},
						() => {},
					);
					self.onLive(async () => void order.push("catalog"));
					return { n: constant(attempt) };
				}),
			worker: (h) =>
				h.serve(Chat, (_params, _principal, self) => {
					const catalog = self.get(Catalog, {});
					self.onLive(async () => void order.push("chat"));
					return { n: catalog.n };
				}),
		});
		const view = tab.hold(Chat, { session: "S1" }, context);
		for (let round = 0; round < 5; round++) await transported();
		expect(view.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { message: "waiting for app.catalog: app.catalog: offline" } },
			retryAt: undefined,
		});
		// The catalog's own backoff (1 s) is the only timer: it retries, and the chain goes on in order.
		await vi.advanceTimersByTimeAsync(1_000);
		for (let round = 0; round < 5; round++) await transported();
		expect(view.state.value).toEqual({ kind: "live" });
		expect(order).toEqual(["catalog", "chat"]);
		expect(view.n.value).toBe(2);
	});
});

describe('a load whose setup throws (decision "Per plugin at startup and reload")', () => {
	it("leaves that plugin out and reports it; the others publish, the host and its links stay open", async () => {
		const host = createHost<TestPrincipal>({ principal: { kind: "server" }, onError: () => {} });
		const [a, b] = memoryLinkPair();
		const [c, d] = memoryLinkPair();
		host.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		host.connect(c, { principal: { kind: "server" }, codec: testCodec() }, context);
		const child = new RawPeer(b);
		const parent = new RawPeer(d);
		const broken = defineFacet<TestPrincipal>(() => {
			throw new Error("setup threw");
		});
		const report = await host.load(
			[
				{ name: "@test/broken", facet: broken },
				{
					name: "@test/app",
					facet: defineFacet<TestPrincipal>((h) => h.serve(Info, () => ({ title: constant("t") }))),
				},
			],
			context,
		);
		expect(report.failed).toEqual([
			{ plugin: "@test/broken", error: expect.objectContaining({ message: 'plugin "@test/broken": setup threw' }) },
		]);
		await transported();
		expect([child.closed, parent.closed]).toEqual([false, false]);
		expect((await host.get(Info, {}, context)).title.value).toBe("t");
		// What the left-out plugin would have served waits as any missing type does.
		expect(host.hold(Page, { id: 1 }, context).state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting" },
		});
		await host.close(context);
	});
});
