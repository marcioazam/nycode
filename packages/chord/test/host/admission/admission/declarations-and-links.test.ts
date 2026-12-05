// Admission declaration errors, and admission over a link.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, remote } from "../../../../src/contracts/index.ts";
import { Decision } from "../../../../src/host/admission/admission.ts";
import {
	type Admit,
	allow,
	createHost,
	defineFacet,
	type FacetHost,
	type HostError,
	type Self,
} from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { linked, statesOf } from "../../../support/links.ts";
import { changesOf, delivered, expectCollected, rejection, valuesOf } from "../../../support/observation.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import {
	Access,
	accessFacet,
	attempts,
	Doc,
	type DocCode,
	decisions,
	docFacet,
	messageAdmit,
	messageOf,
	role,
	Share,
	served,
	told,
	Work,
} from "./admission-test-support.ts";

describe("declaration errors", () => {
	/** The errors of a load of one facet. */
	async function refused(setup: (facet: FacetHost<TestPrincipal>) => void): Promise<string[]> {
		const h = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const { failed } = await h.load([{ name: "@test/app", facet: defineFacet<TestPrincipal>(setup) }], context);
		await h.close(context);
		return failed.map(({ error }) => (error as Error).message);
	}

	it("refuse an admission without admit, admit without an admission, and either on a local type", async () => {
		const Plain = remote("test.plain", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: int() },
		});
		const serve = (facet: FacetHost<TestPrincipal>) => facet.serve as (...args: unknown[]) => void;
		const factory = () => ({ n: constant(1) });
		const admit = () => constant(allow({ mode: "read" }));
		expect(await refused((facet) => serve(facet)(Doc, factory))).toEqual([
			'plugin "@test/app": test.doc: its contract takes an admission (its admission or ticks): serve it with admit',
		]);
		expect(await refused((facet) => serve(facet)(Plain, factory, { admit }))).toEqual([
			'plugin "@test/app": test.plain: admit needs an admission or ticks in the contract',
		]);
		expect(await refused((facet) => serve(facet)(Share, () => ({ open: constant("yes") }), { admit }))).toEqual([
			'plugin "@test/app": test.share: only a remote type takes an admission (admit)',
		]);
	});

	it("break the attempt: a job in an admitted factory, a declaration outside admit's four, a value that is no decision", async () => {
		const job = await served(
			{ built: [], declare: (self) => void self.job(Work, { run: async () => 1 }) },
			{ mode: "read" },
		);
		expect(told(await rejection(job.h.get(Doc, { id: "a" }, context))).message).toContain(
			"test.doc(a): self.job is not declared in an admitted object: work for a person lives in a local store",
		);
		await job.h.close(context);

		const outside = await served({
			built: [],
			admit: (_params, _principal, self) => {
				(self as unknown as Self<TestPrincipal>).writable(1);
				return constant(allow({ mode: "read" as const }));
			},
		});
		expect(((await rejection(outside.h.get(Doc, { id: "a" }, context))) as Error).message).toContain(
			"writable is not a function",
		);
		await outside.h.close(context);

		const admit = (() => constant({ kind: "maybe" })) as unknown as Admit<typeof Doc, TestPrincipal>;
		const value = await served({ built: [], admit });
		expect(told(await rejection(value.h.get(Doc, { id: "a" }, context))).message).toBe(
			"test.doc(a): its admission's value is neither allow(value) nor deny(reason)",
		);
		await value.set("read");
		const plain = (() => allow({ mode: "read" })) as unknown as Admit<typeof Doc, TestPrincipal>;
		await value.reload({ doc: docFacet({ built: [], admit: plain }) });
		expect(told(await rejection(value.h.get(Doc, { id: "b" }, context))).message).toContain(
			"test.doc(b): admit returns a JSON watchable of allow(value) or deny(reason)",
		);
		await value.h.close(context);
	});
});

describe("over a link", () => {
	/** A server serving `Access` and `Doc`, and a client (an owner) connected to it. */
	async function overLink(code: DocCode = { built: [] }) {
		const linkedHosts = await linked((facet) => {
			accessFacet().setup(facet, { contribute: () => {} });
			docFacet(code).setup(facet, { contribute: () => {} });
		});
		const access = await linkedHosts.server.get(Access, {}, context);
		const set = (mode: string) => access.set({ who: "owner", mode }, context);
		return { ...linkedHosts, set };
	}

	it("a denied hold is failed { denied }; a denial of a bound one drops its replicas, an allow binds it again", async () => {
		const { server, client, set } = await overLink();
		const doc = client.hold(Doc, { id: "a" }, context);
		const states = statesOf(await doc.state.watch(context));
		await delivered();
		expect(doc.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "denied", error: { code: "forbidden", message: "no access" } },
		});
		expect(told(await rejection(client.get(Doc, { id: "a" }, context)))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		await set("write");
		await delivered();
		expect([doc.state.value.kind, role(doc), doc.text.value]).toEqual(["live", "writer", "t"]);
		const frames = changesOf(await doc.text.watch(context));
		await set("none");
		await delivered();
		expect(role(doc)).toBe(undefined);
		expect(told(await rejection((async () => doc.text.value)()))).toEqual({
			code: "forbidden",
			message: "no access",
		});
		expect(valuesOf(frames)).toEqual([{ failed: "no access" }]);
		await set("read");
		await delivered();
		expect([doc.state.value.kind, role(doc), doc.text.value]).toEqual(["live", "reader", "t"]);
		expect(valuesOf(frames)).toEqual([{ failed: "no access" }, "t"]);
		expect(states).toEqual(["failed: no access", "loading", "live", "failed: no access", "loading", "live"]);
		doc.release();
		await client.close(context);
		await server.close(context);
	});

	it("a denial's message reaches the holder over the link (slice 15 §2)", async () => {
		const { server, client, set } = await overLink({ built: [], admit: messageAdmit });
		await set("deny:noShare");
		const doc = client.hold(Doc, { id: "a" }, context);
		await waitFor(() => expect(messageOf(doc)).toEqual({ namespace: "docs", key: "noShare", params: ["owner"] }));
		await set("deny:later");
		await waitFor(() => expect(messageOf(doc)).toMatchObject({ key: "later" }));
		doc.release();
		await client.close(context);
		await server.close(context);
	});

	it("a running call is answered forbidden/revoked by a denial, unavailable by another value", async () => {
		const { server, client, set } = await overLink({ built: [], gate: new Promise<void>(() => {}) });
		await set("write");
		const doc = await client.get(Doc, { id: "a" }, context);
		const first = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await delivered();
		await set("none");
		expect(told(await first)).toMatchObject({ code: "forbidden", reason: "revoked" });
		await set("write");
		await delivered();
		const second = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await delivered();
		await set("read");
		expect(told(await second)).toMatchObject({ code: "unavailable" });
		await client.close(context);
		await server.close(context);
	});

	it("a call still waiting for a call-window slot at a denial is rejected forbidden/revoked, as one in flight, and never sent", async () => {
		const server = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			callWindow: 1,
			onError: () => {},
		});
		const ran: string[] = [];
		const write = async (text: string) => void ran.push(text);
		const facets = [
			{ name: "@test/access", facet: accessFacet() },
			{ name: "@test/doc", facet: docFacet({ built: [], gate: new Promise<void>(() => {}), write }) },
		];
		await server.load(facets, context);
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" } }, context);
		client.connect(b, { principal: { kind: "server" } }, context);
		const access = await server.get(Access, {}, context);
		await access.set({ who: "owner", mode: "write" }, context);
		const doc = await client.get(Doc, { id: "a" }, context);
		const writer = { write: doc.write! };
		// The server announced a window of one call: the others wait at the consumer. The running call's answer frees
		// its slot, so the second is sent and crosses the `failed` on the wire; the third still waits when it arrives.
		const running = rejection(writer.write("running", context));
		const crossing = rejection(writer.write("crossing", context));
		const waiting = rejection(writer.write("waiting", context));
		await delivered();
		await access.set({ who: "owner", mode: "none" }, context);
		const revokedCall = { code: "forbidden", reason: "revoked", message: "test.doc(a): no access" };
		expect([told(await running), told(await crossing), told(await waiting)]).toEqual([
			revokedCall,
			revokedCall,
			revokedCall,
		]);
		await delivered();
		expect(ran).toEqual([]);
		// A call first made after the denial meets the denied reference: its plain `forbidden`.
		expect(told(await rejection(writer.write("late", context)))).toEqual({ code: "forbidden", message: "no access" });
		await client.close(context);
		await server.close(context);
	});

	it("a second reference joins a denied hold and shows the denial; both go live with the allow", async () => {
		const { server, client, set } = await overLink();
		const first = client.hold(Doc, { id: "a" }, context);
		await delivered();
		const second = client.hold(Doc, { id: "a" }, context);
		expect(second.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		await set("read");
		await delivered();
		expect([first.state.value.kind, second.state.value.kind]).toEqual(["live", "live"]);
		// One wire hold: one object, one presence entry.
		expect(server.references(Doc).value.length).toBe(1);
		await client.close(context);
		await server.close(context);
	});

	it("host.revoke ends a denied principal's object: its admission's requests go with it", async () => {
		const errors: HostError[] = [];
		const server = createHost<TestPrincipal, string>({
			address: Server(),
			principal: { kind: "server" },
			revokedBy: (principal) => (principal.kind === "owner" ? ["owner"] : []),
			onError: (error) => errors.push(error),
		});
		const facets = [
			{ name: "@test/access", facet: accessFacet() },
			{ name: "@test/doc", facet: docFacet({ built: [] }) },
		];
		await server.load(facets, context);
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "owner" } }, context);
		client.connect(b, { principal: { kind: "server" } }, context);
		const before = decisions.length;
		const doc = client.hold(Doc, { id: "a" }, context);
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(server.activity.value.references).toBe(1);
		server.revoke("owner", context);
		await delivered();
		expect(server.activity.value.references).toBe(0);
		await expectCollected(...decisions.slice(before));
		expect(errors).toEqual([]);
		await client.close(context);
		await server.close(context);
	});

	// ERNDL-1289: a guard on the regrant path (another allowed value seals the attempt and admits afresh): what each
	// sealed attempt had goes once its successor's admission bound, so re-admissions never accumulate.
	it("a regrant releases the sealed attempt, its decision and its admission's reference: 20 keep one of each", async () => {
		const { server, client, set } = await overLink();
		const admitted: WeakRef<object>[] = [];
		const get = Decision.prototype.get;
		Decision.prototype.get = function (this: Decision, ...args: Parameters<typeof get>) {
			const reference = get.apply(this, args);
			admitted.push(new WeakRef(reference));
			return reference;
		} as typeof get;
		try {
			await set("read");
			const first = { attempts: attempts.length, decisions: decisions.length };
			const doc = client.hold(Doc, { id: "a" }, context);
			await waitFor(() => expect(role(doc)).toBe("reader"));
			for (let regrant = 1; regrant <= 20; regrant++) {
				const mode = regrant % 2 === 1 ? "write" : "read";
				await set(mode);
				await waitFor(() => expect(role(doc)).toBe(mode === "write" ? "writer" : "reader"));
			}
			await delivered();
			const made = {
				attempts: attempts.slice(first.attempts),
				decisions: decisions.slice(first.decisions),
				references: admitted.splice(0),
			};
			expect([made.attempts.length, made.decisions.length, made.references.length]).toEqual([21, 21, 21]);
			await expectCollected(
				...made.attempts.slice(0, -1),
				...made.decisions.slice(0, -1),
				...made.references.slice(0, -1),
			);
			expect([made.attempts, made.decisions, made.references].map((made) => made.at(-1)!.deref())).not.toContain(
				undefined,
			);
			doc.release();
		} finally {
			Decision.prototype.get = get;
		}
		await client.close(context);
		await server.close(context);
	});
});
