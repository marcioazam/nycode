// Admitted objects over time: a failed one, an admission's requests, presence, linger, parked_long and retry.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { local, obj, remote, str } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { Decision } from "../../../../src/host/admission/admission.ts";
import { ChordHost } from "../../../../src/host/host.ts";
import { type Admit, allow, createHost, defineFacet, type HostError, type Self } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { failLive, Server, type TestPrincipal } from "../../../support/hosts.ts";
import { delivered, expectCollected, metered } from "../../../support/observation.ts";
import {
	Access,
	accessFacet,
	admitBy,
	Doc,
	decisions,
	docFacet,
	objects,
	Panel,
	reports,
	role,
	served,
	started,
} from "./admission-test-support.ts";

describe("a failed admitted object", () => {
	it("that failed live follows a denial: failed { denied }, no value, out of presence, its factory not run again", async () => {
		const built: string[] = [];
		const selves: Self<TestPrincipal>[] = [];
		const { h, errors, set } = await served({ built, declare: (self) => void selves.push(self) }, { mode: "read" });
		const present = h.references(Doc);
		const doc = await h.get(Doc, { id: "a" }, context);
		failLive(objects, selves[0]!, new ChordError({ code: "unavailable", message: "broke live" }));
		await delivered();
		// Failed: its last value stays readable, its holder listed.
		expect([doc.state.value.kind, doc.text.value, present.value.length]).toEqual(["failed", "t", 1]);
		const made = decisions.length;
		await set("none");
		// In the denial's flush, with no new attempt.
		expect(doc.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "denied", error: { code: "forbidden", message: "no access" } },
			retryAt: undefined,
		});
		expect(() => doc.text.value).toThrow("no access");
		expect([role(doc), present.value]).toEqual([undefined, []]);
		await delivered();
		expect([built, decisions.length - made]).toEqual([["a:read"], 0]);
		// Allowed again: another decision than the denial, so the object is retried.
		await set("read");
		await delivered();
		expect([doc.state.value.kind, doc.text.value, built]).toEqual(["live", "t", ["a:read", "a:read"]]);
		expect(errors.map(({ kind }) => kind)).toEqual(["object_failed"]);
		await h.close(context);
	});

	it("whose factory broke for one value is retried by another allowed value, and by nothing else", async () => {
		const built: string[] = [];
		const declare = (_self: Self<TestPrincipal>, mode: string) => {
			if (mode === "write") throw new Error("the writer is broken");
		};
		const { h, set } = await served({ built, declare }, { mode: "write" });
		const doc = h.hold(Doc, { id: "a" }, context);
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		// An equal decision and a failed source change nothing: the broken factory is not run again.
		await set("read", "guest");
		await set("throw");
		await delivered();
		expect([doc.state.value, built]).toMatchObject([{ kind: "failed", cause: { kind: "broken" } }, ["a:write"]]);
		await set("read");
		await delivered();
		expect([doc.state.value.kind, role(doc), built]).toEqual(["live", "reader", ["a:write", "a:read"]]);
		doc.release();
		await h.close(context);
	});

	// Found by the review of the hold-memory pass (2026-11-25): a decision follows its references' states until its
	// attempt's context is aborted, not for its own life.
	it("whose factory broke is not retried by a reference of its admission that went down and came back", async () => {
		const built: string[] = [];
		const admit: Admit<typeof Doc, TestPrincipal> = (_params, _principal, self) => {
			self.get(Access, {});
			return constant(allow({ mode: "read" }));
		};
		const declare = () => {
			if (built.length === 1) throw new Error("the factory is broken");
		};
		const { h, reload } = await served({ built, admit, declare });
		const doc = h.hold(Doc, { id: "a" }, context);
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		// Its admission's reference parks on a type nobody serves, then is live again: the decision is the same allow.
		await reload({ access: accessFacet({ needsMissing: true }) });
		await delivered();
		await reload({ access: accessFacet() });
		await delivered();
		expect([doc.state.value, built]).toMatchObject([{ kind: "failed", cause: { kind: "broken" } }, ["a:read"]]);
		doc.release();
		await h.close(context);
	});

	// Found by the same review: the follows end ahead of the listeners of signals made from the attempt's context
	// later (an opener's). Ended after them, the admission below ran twice and the object showed `failed { waiting }`.
	it("whose opener timed out is not admitted again by a reference that fails in the opener's abort listener", async () => {
		const Health = local("test.health", { version: 1, params: {}, members: { status: str() } });
		const Item = remote("test.item", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { name: str() },
			admission: obj({}),
		});
		let fail = (): void => {
			throw new Error("the monitor is not followed yet");
		};
		const stopped = Promise.withResolvers<void>();
		let admitted = 0;
		const facet = defineFacet<TestPrincipal>((host) => {
			host.serve(Health, (_, self) => ({
				status: self.follow(async (observer) => {
					fail = () => observer.end({ kind: "failed", error: new Error("the monitor stopped") });
					return { value: "ok", detach() {} };
				}),
			}));
			host.serve(
				Item,
				(_params, _principal, _admitted, self) => {
					// An opener that never opens; cancelled (the ready timeout), it stops the monitor in its abort listener.
					self.open(
						(opening) => {
							const { context: waiting } = withCancel(opening);
							return new Promise<never>((_resolve, reject) => {
								waiting.abortSignal!.addEventListener("abort", () => {
									fail();
									stopped.resolve();
									reject(waiting.abortSignal!.reason);
								});
							});
						},
						() => {},
					);
					return { name: constant("item") };
				},
				{
					admit: (_params, _principal, self) => {
						admitted++;
						self.get(Health, {});
						return constant(allow({}));
					},
				},
			);
		});
		const options = {
			address: Server(),
			principal: { kind: "server" },
			readyTimeout: 50,
			onError: () => {},
		} as const;
		const h = createHost<TestPrincipal>(options);
		await h.load([{ name: "@test/health", facet }], context);
		const item = h.hold(Item, {}, context);
		await stopped.promise;
		await delivered();
		expect([admitted, item.state.value]).toMatchObject([1, { kind: "failed", cause: { kind: "transient" } }]);
		item.release();
		await h.close(context);
	});

	// Found by the same review, on a decision of its own (no owner of today cancels in its first telling): a context
	// aborted by a reference's first telling ends that reference's follow too, and follows no later one.
	it("a decision whose first telling aborts its context is told of no reference after it", async () => {
		const Health = local("test.health", { version: 1, params: {}, members: { status: str() } });
		let fail = (): void => {
			throw new Error("the monitor is not followed yet");
		};
		const facet = defineFacet<TestPrincipal>((host) =>
			host.serve(Health, (_, self) => ({
				status: self.follow(async (observer) => {
					fail = () => observer.end({ kind: "failed", error: new Error("the monitor stopped") });
					return { value: "ok", detach() {} };
				}),
			})),
		);
		const h = new ChordHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		await h.load([{ name: "@test/health", facet }], context);
		const held = await h.get(Health, {}, context);
		const stopping = withCancel(context);
		let told = 0;
		const decision = new Decision({
			host: h,
			label: "a decision",
			caller: { principal: h.principal, incarnation: h.incarnation },
			dependent: undefined,
			version: undefined,
			moved: () => {
				if (++told === 1) stopping.cancel();
			},
		});
		decision.declare((self) => {
			self.get(Health, {});
			self.get(Health, {});
			return constant(allow(null));
		}, stopping.context);
		expect(told).toBe(1);
		fail();
		expect(told).toBe(1);
		decision.release();
		held.release();
		await h.close(context);
	});
});

describe("an admission's requests", () => {
	it("are kept across a rebuild until the successor's bound: a source held only by them never ends", async () => {
		const shares: string[] = [];
		const errors: HostError[] = [];
		const h = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			onError: (e) => errors.push(e),
		});
		const facets = [
			{ name: "@test/access", facet: accessFacet() },
			{ name: "@test/doc", facet: docFacet({ built: [], admit: admitBy(true) }, Doc, shares) },
		];
		await h.load(facets, context);
		const access = await h.get(Access, {}, context);
		await access.set({ who: "server", mode: "read" }, context);
		const doc = await h.get(Doc, { id: "a" }, context);
		await access.set({ who: "server", mode: "write" }, context);
		await delivered();
		await access.set({ who: "server", mode: "none" }, context);
		await delivered();
		await access.set({ who: "server", mode: "read" }, context);
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		// One `Share(a)` through three rebuilds and a denial (it has no linger: a gap would have ended it).
		expect(shares).toEqual(["a"]);
		doc.release();
		await delivered();
		// Released with the object: the next holder's admission makes a new one.
		(await h.get(Doc, { id: "a" }, context)).release();
		expect(shares).toEqual(["a", "a"]);
		expect(errors).toEqual([]);
		await h.close(context);
	});

	it("stay with a sealed attempt while no later admission bound: a retry finds its source still held", async () => {
		const { h, reload } = await served({ built: [], admit: admitBy(true) }, { mode: "read" });
		const doc = await h.get(Doc, { id: "kept" }, context);
		let runs = 0;
		// Staging records the first run; the successor's own run throws before it declares anything.
		const flaky: Admit<typeof Doc, TestPrincipal> = (params, principal, self) => {
			if (++runs === 2) throw new Error("admit threw");
			return admitBy(true)(params, principal, self);
		};
		expect((await reload({ doc: docFacet({ built: [], admit: flaky }) })).failed).toEqual([]);
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		doc.retry();
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		// The share was held by the sealed attempt's admission throughout: it never ended, so no second object.
		expect(started.filter((label) => label === "test.share(kept)")).toEqual(["test.share(kept)"]);
		await h.close(context);
	});

	it("are collected with their decisions once the object ends", async () => {
		const { h, set } = await served({ built: [] }, { mode: "read" });
		const before = decisions.length;
		const doc = await h.get(Doc, { id: "gc" }, context);
		await set("write");
		await delivered();
		await set("none");
		await delivered();
		doc.release();
		await delivered();
		const made = decisions.slice(before);
		expect(made.length).toBe(3);
		await expectCollected(...made);
		await h.close(context);
	});

	it("cost one decision read per change of a source, and no factory run for an equal one", async () => {
		const { telemetry, counts } = await metered();
		const built: string[] = [];
		const h = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			telemetry,
			onError: () => {},
		});
		const facets = [
			{ name: "@test/access", facet: accessFacet() },
			{ name: "@test/doc", facet: docFacet({ built }) },
		];
		await h.load(facets, context);
		const access = await h.get(Access, {}, context);
		await access.set({ who: "server", mode: "read" }, context);
		const doc = await h.get(Doc, { id: "a" }, context);
		const before = counts()["chord.derive.computes"] ?? 0;
		await access.set({ who: "guest", mode: "read" }, context);
		// The store's `modes` derive and the admission's derive over it: one compute each, nothing else.
		expect((counts()["chord.derive.computes"] ?? 0) - before).toBe(2);
		expect(built).toEqual(["a:read"]);
		doc.release();
		await h.close(context);
	});
});

describe("presence, linger, parked_long and retry", () => {
	it("lists a holder from its first allow until a denial", async () => {
		const { h, set } = await served({ built: [] });
		const present = h.references(Doc);
		const doc = h.hold(Doc, { id: "a" }, context);
		await delivered();
		expect(present.value).toEqual([]);
		await set("read");
		await delivered();
		expect(present.value.map(({ params }) => params)).toEqual([{ id: "a" }]);
		// Another allowed value rebuilds the object: its holder stays listed.
		await set("write");
		expect(present.value.length).toBe(1);
		await delivered();
		await set("none");
		expect(present.value).toEqual([]);
		// A list made while denied shows none either.
		expect(h.references(Doc).value).toEqual([]);
		doc.release();
		await h.close(context);
	});

	it("unlists a holder when the attempt that parks denied is not one a seal started with the denial", async () => {
		const { h, set } = await served({ built: [] }, { mode: "read" });
		const present = h.references(Doc);
		const doc = await h.get(Doc, { id: "a" }, context);
		// The source fails: the object waits on it, still listed (no denial yet).
		await set("throw");
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect(present.value.length).toBe(1);
		// The parked attempt reads the denial itself.
		await set("none");
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(present.value).toEqual([]);
		doc.release();
		await h.close(context);
	});

	it("ends a lingering object without holders when its decision changes", async () => {
		const built: string[] = [];
		const { h, set } = await served({ built, linger: 60_000 }, { mode: "read" });
		(await h.get(Doc, { id: "a" }, context)).release();
		await delivered();
		expect(h.activity.value.lingering).toBe(1);
		await set("write");
		await delivered();
		// Ended, not rebuilt for nobody.
		expect(h.activity.value.lingering).toBe(0);
		expect(built).toEqual(["a:read"]);
		await h.close(context);
	});

	it("reports no parked_long for a denial, of the object or of a dependent parked on it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 0 });
		try {
			const { h, errors } = await served({ built: [] }, { readyTimeout: 50 });
			const doc = h.hold(Doc, { id: "a" }, context);
			const panel = h.hold(Panel, { id: "a" }, context);
			await vi.advanceTimersByTimeAsync(10);
			expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
			expect(panel.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
			await vi.advanceTimersByTimeAsync(500);
			expect(reports(errors)).toEqual([]);
			doc.release();
			panel.release();
			await h.close(context);
		} finally {
			vi.useRealTimers();
		}
	});

	it("ref.retry() on a denied object starts nothing; on one parked on a failed source it passes on", async () => {
		const built: string[] = [];
		const broken = { on: false };
		const { h, set, reload } = await served({ built });
		const doc = h.hold(Doc, { id: "a" }, context);
		await delivered();
		const made = decisions.length;
		doc.retry();
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(decisions.length).toBe(made);
		// The source fails (its new code's native does not open): the allowed object waits on it instead.
		await set("read");
		await delivered();
		broken.on = true;
		await reload({ access: accessFacet({ broken }) });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		broken.on = false;
		doc.retry();
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read", "a:read"]);
		doc.release();
		await h.close(context);
	});
});
