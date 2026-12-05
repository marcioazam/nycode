// What a decision makes of the value its `admit` returned: plugin code is bundled without type checks, so the value of
// an allow may be anything.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { local, method, obj, remote, str } from "../../../../src/contracts/index.ts";
import type { ChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { Decision } from "../../../../src/host/admission/admission.ts";
import type { ChordHost } from "../../../../src/host/host.ts";
import { type Admit, allow, createHost, defineFacet, deny, type HostError } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { tickLabel } from "../../../support/links.ts";
import { delivered, expectCollected, rejection } from "../../../support/observation.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import {
	Access,
	Doc,
	decisions,
	messageAdmit,
	messageOf,
	reading,
	reports,
	served,
	told,
} from "./admission-test-support.ts";

describe("a decision's value", () => {
	it("a route allow is compared directly without JSON serialization: settle and now return it, neither throws", async () => {
		const host = createHost({ onError: () => {} });
		await host.load([], context);
		const chord = host as ChordHost;
		const decision = new Decision({
			host: chord,
			label: "test.doc(a)",
			caller: { principal: undefined, incarnation: chord.incarnation },
			dependent: undefined,
			version: undefined,
			moved: () => {},
		});
		// A BigInt has no JSON text (`JSON.stringify` throws on it); decisions compare directly (`sameJson`, hot-path pass).
		decision.declare(() => constant({ kind: "allow", value: 1n } as never), context);
		const allowed = await decision.settle({ blockedBy: () => {} }, context);
		expect(allowed).toMatchObject({ kind: "allow", value: 1n });
		expect(decision.now(context)).toBe(allowed);
		decision.release();
		await host.close(context);
	});
});

describe("a denial's message (slice 15 §2)", () => {
	const admit = messageAdmit;

	it("reaches the holder with the reason; without one there are no details", async () => {
		const built: string[] = [];
		const { h, set } = await served({ built, admit }, { mode: "deny:noShare" });
		const doc = h.hold(Doc, { id: "a" }, context);
		await waitFor(() => expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } }));
		expect(told((doc.state.value as { cause: { error: unknown } }).cause.error)).toEqual({
			code: "forbidden",
			message: "no access",
		});
		expect(messageOf(doc)).toEqual({ namespace: "docs", key: "noShare", params: ["server"] });
		await set("none");
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(messageOf(doc)).toBe(undefined);
		expect(built).toEqual([]);
		await h.close(context);
	});

	it("goes with a call refused by the denial and with one running at the seal", async () => {
		const gate = Promise.withResolvers<void>();
		const { h, set } = await served({ built: [], admit, gate: gate.promise }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const running = rejection(doc.write!("x", context));
		await set("deny:revoked");
		const revokedCall = (await running) as ChordError;
		expect([revokedCall.code, revokedCall.reason]).toEqual(["forbidden", "revoked"]);
		expect((revokedCall.details as { message: unknown }).message).toEqual({
			namespace: "docs",
			key: "revoked",
			params: ["server"],
		});
		const refused = (await rejection(doc.text.watch(context).then(() => doc.text.value))) as ChordError;
		expect(refused.code).toBe("forbidden");
		expect((refused.details as { message: unknown }).message).toMatchObject({ key: "revoked" });
		gate.resolve();
		await h.close(context);
	});

	it("is part of the decision: another message is a new failure, without a rebuild or a new hold", async () => {
		const built: string[] = [];
		const { h, set } = await served({ built, admit }, { mode: "deny:first" });
		const doc = h.hold(Doc, { id: "a" }, context);
		await waitFor(() => expect(messageOf(doc)).toMatchObject({ key: "first" }));
		const started = decisions.length;
		await set("deny:second");
		await waitFor(() => expect(messageOf(doc)).toMatchObject({ key: "second" }));
		expect([built, decisions.length - started]).toEqual([[], 0]);
		await h.close(context);
	});

	it("is told apart from a reason that ends like its JSON (review round 2, Sol 3)", async () => {
		const message = { namespace: "docs", key: "noShare", params: ["server"] };
		// The message's canonical JSON, as a key that joins reason and message would end.
		const reason = 'no access {"key":"noShare","namespace":"docs","params":["server"]}';
		const admit: Admit<typeof Doc, TestPrincipal> = (_params, principal, self) =>
			self.derive([self.get(Access, {}).modes], ([all]) =>
				all[principal.kind] === "plain" ? deny(reason) : deny("no access", message),
			);
		const { h, set } = await served({ built: [], admit }, { mode: "plain" });
		const doc = h.hold(Doc, { id: "a" }, context);
		await waitFor(() => expect(doc.state.value).toMatchObject({ cause: { error: { message: reason } } }));
		await set("message");
		await waitFor(() => expect(messageOf(doc)).toEqual(message));
		await h.close(context);
	});

	it("that is no message as data breaks the attempt, reported once", async () => {
		const { h, errors } = await served({ built: [], admit }, { mode: "bad" });
		const doc = h.hold(Doc, { id: "a" }, context);
		await waitFor(() => expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } }));
		expect(reports(errors)).toEqual([
			"activation_failed: test.doc(a): its denial's message is no message as data (MessageSchema): no access",
		]);
		await h.close(context);
	});
});

describe("an empty grant (review round 1, Astra 6)", () => {
	it("allow without granted and with an empty list are one decision: switching between them rebuilds nothing", async () => {
		const built: string[] = [];
		const admit: Admit<typeof Doc, TestPrincipal> = (_params, principal, self) =>
			self.derive([self.get(Access, {}).modes], ([all]) =>
				all[principal.kind] === "listed" ? allow({ mode: "read", granted: [] }) : allow({ mode: "read" }),
			);
		const { h, set } = await served({ built, admit }, { mode: "unlisted" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const started = decisions.length;
		await set("listed");
		await set("unlisted");
		await delivered();
		expect([built, decisions.length - started, doc.state.value.kind]).toEqual([["a:read"], 0, "live"]);
		await h.close(context);
	});
});

describe("an equal decision of another object (hot-path pass, 2026-11-26)", () => {
	const Picked = remote("eq.thing", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { name: str() },
		methods: { add: method(str(), str()) },
		ticks: { adder: { gives: ["add"] }, export: { label: tickLabel("export") } },
	});
	const Picks = defineDocument("picks", {
		schema: obj({ pick: str() }),
		version: 1,
		initial: () => ({ pick: "first" }),
	});
	const Pick = local("eq.pick", { version: 1, params: {}, members: { pick: str(), set: method(str()) } });
	const message = { namespace: "docs", key: "noShare", params: [1, "a"] };
	/** Each read makes its decision afresh: equal ones are other objects. */
	const cases: Record<string, () => unknown> = {
		first: () => allow({ level: 1, tags: ["x"], n: 0, granted: ["adder", "export"] }),
		reordered: () => allow({ granted: ["export", "adder", "adder"], n: -0, tags: ["x"], level: 1 }),
		data: () => allow({ level: 2, tags: ["x"], n: 0, granted: ["adder", "export"] }),
		fewer: () => allow({ n: 0, tags: ["x"], level: 2, granted: ["adder", "adder"] }),
		unknown: () => allow({ n: 0, tags: ["x"], level: 2, granted: ["adder", "nope"] }),
		member: () => allow({ n: 0, tags: ["x"], level: 2, granted: ["adder", "add"] }),
		denied: () => deny("no", message),
		deniedAgain: () => deny("no", { params: [1, "a"], key: "noShare", namespace: "docs" }),
		otherMessage: () => deny("no", { ...message, params: [2, "a"] }),
	};

	async function picked() {
		const errors: HostError[] = [];
		const built: unknown[] = [];
		const h = createHost<TestPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			onError: (error) => errors.push(error),
		});
		const facet = defineFacet<TestPrincipal>((host) => {
			host.serve(Pick, (_, self) => {
				const state = self.document(Picks);
				return {
					pick: self.derive([state], ([s]) => s.pick),
					set: async (pick, ctx) => {
						await state.change((draft) => {
							draft.pick = pick;
						}, ctx);
						return null;
					},
				};
			});
			host.serve(
				Picked,
				(_params, _principal, admitted) => {
					built.push(admitted);
					return { name: constant("n"), add: async (text: string) => text };
				},
				{ admit: (_p, _principal, self) => self.derive([self.get(Pick, {}).pick], ([p]) => cases[p]!() as never) },
			);
		});
		await h.load([{ name: "@test/picked", facet }], context);
		const pick = await h.get(Pick, {}, context);
		const set = async (name: string) => {
			await pick.set(name, context);
			await delivered();
		};
		return { h, set, built, errors };
	}

	it("names in another order, repeated, and -0 for 0 are the same decision: no rebuild, the same granted set", async () => {
		const { h, set, built } = await picked();
		const thing = await h.get(Picked, {}, context);
		const granted = thing.granted;
		expect([...granted]).toEqual(["adder", "export", "add"]);
		await set("reordered");
		expect([built.length, thing.granted, thing.state.value.kind]).toEqual([1, granted, "live"]);
		expect(thing.granted).toBe(granted);
		// The factory's value is the first one's: an equal decision is that decision.
		expect(built[0]).toMatchObject({ level: 1, tags: ["x"], n: 0 });
		await set("data");
		await waitFor(() => expect(built).toHaveLength(2));
		expect(built[1]).toMatchObject({ level: 2 });
		await set("fewer");
		await waitFor(() => expect([...thing.granted]).toEqual(["adder", "add"]));
		expect(built).toHaveLength(3);
		await h.close(context);
	});

	it("a name that is no tick breaks even when the data and the other names are the last decision's", async () => {
		const { h, set, errors } = await picked();
		await set("fewer");
		const thing = await h.get(Picked, {}, context);
		await set("unknown");
		await waitFor(() => expect(thing.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } }));
		expect(reports(errors)).toEqual([
			'activation_failed: eq.thing: its admission granted "nope": no tick of its contract',
		]);
		await h.close(context);
	});

	it("a member's name breaks too: members are granted through the ticks that give them (D149)", async () => {
		const { h, set, errors } = await picked();
		await set("member");
		const thing = h.hold(Picked, {}, context);
		await waitFor(() => expect(thing.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } }));
		expect(reports(errors)).toEqual([
			'activation_failed: eq.thing: its admission granted "add": no tick of its contract',
		]);
		await h.close(context);
	});

	it("an equal denial of another object is the same failure; another message is a new one", async () => {
		const { h, set } = await picked();
		await set("denied");
		const thing = h.hold(Picked, {}, context);
		await waitFor(() => expect(thing.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } }));
		const shown = thing.state.value;
		await set("deniedAgain");
		expect(thing.state.value).toBe(shown);
		await set("otherMessage");
		await waitFor(() => expect(thing.state.value).not.toBe(shown));
		expect(thing.state.value).toMatchObject({ cause: { error: { details: { message: { params: [2, "a"] } } } } });
		await h.close(context);
	});
});

// Found by the review of the hot-path pass (Astra, 2026-11-26): a direct comparison only for plain JSON; anything else
// as before (its text made at read time), with the same order of checks, counts and errors.
describe("a re-read of a value that is no plain JSON", () => {
	it("a released decision still reachable keeps no list its source dropped", async () => {
		const { decision, source } = reading();
		const ref = (() => {
			const raw = Array(40).fill("a");
			source.next = { kind: "allow", value: { granted: raw } };
			decision.now(context);
			return new WeakRef(raw);
		})();
		decision.release();
		source.next = null;
		await expectCollected(ref);
		expect(decision.dependencies).toHaveLength(0);
	});

	it("equal values nested 5,000 deep, built apart, are one decision", () => {
		const deep = (depth: number) => {
			let x: unknown = 0;
			for (let level = 0; level < depth; level++) x = { x };
			return { kind: "allow", value: { x } };
		};
		for (let depth = 250; depth <= 5000; depth += 250) {
			const { decision, source } = reading();
			source.next = deep(depth);
			const first = decision.now(context);
			source.next = deep(depth);
			expect(decision.now(context) === first).toBe(true);
		}
	});
});

// The reviews of the hot-path pass (Astra, 2026-11-26): what a decision compares a read with, and what it keeps.
describe("what a decision compares a read with", () => {
	function read(decision: ReturnType<typeof reading>, wrapped: unknown) {
		decision.source.next = wrapped;
		return decision.decision.now(context);
	}
	const allowing = (value: unknown) => ({ kind: "allow", value });

	it("the first list and object are collected after an equal read of others while the decision stays", async () => {
		const s = reading();
		const refs = (() => {
			const list = Array(64).fill("a");
			const raw = { granted: list };
			read(s, allowing(raw));
			return [new WeakRef(list), new WeakRef(raw)];
		})();
		read(s, allowing({ granted: ["a"] }));
		await expectCollected(...refs);
		expect(s.decision.now(context).kind).toBe("allow");
	});

	it("equal plain values of other objects: -0, a __proto__ key, null prototypes, frozen data, deep and long", () => {
		const deep = (depth: number) => {
			let value: unknown = 1;
			for (let level = 0; level < depth; level++) value = { value };
			return value;
		};
		const pairs: unknown[][] = [
			[{ v: -0 }, { v: 0 }],
			[JSON.parse('{"__proto__":1}'), Object.assign(Object.create(null), JSON.parse('{"__proto__":1}'))],
			[Object.seal({ x: 2 }), Object.freeze({ x: 2 })],
			...[14, 15, 16, 17].map((depth) => [deep(depth), deep(depth)]),
			...[253, 254, 255, 256, 257].map((length) => [{ v: Array(length).fill("a") }, { v: Array(length).fill("a") }]),
		];
		for (const pair of pairs) {
			const s = reading();
			const first = read(s, allowing(pair[0]));
			for (const value of pair.slice(1)) expect(read(s, allowing(value))).toBe(first);
		}
	});
});

// The third review of the hot-path pass (Astra, 2026-11-26): 30 to 33 names; 31 names compare as 30 do, without expanding again; a changed
// read walks the listed names, not every grant of the contract.
