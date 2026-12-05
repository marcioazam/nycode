// Dependency cycles of ChordObjects across hosts.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, remote, str } from "../../../../src/contracts/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { Session } from "../../../support/hosts.ts";
import { RawPeer, rawWorkers, relayed, testCodec, transported } from "../../../support/links.ts";
import { expectCollected, failures, rejection } from "../../../support/observation.ts";
import { attempted, Far, farHold, Hub, Middle, Near, nearBehindRawWorker, nearHold } from "./object-test-support.ts";

/** `Loop({ here, there })` lives on `here`'s worker and holds `Loop({ here: there, there: here })`. */
const Loop = remote("app.loop", {
	version: 1,
	params: { here: str(), there: str() },
	hostAddress: ({ here }) => Session({ id: here }),
	state: { n: int() },
});

/** A tab, a server and its workers over trusted route links, serving the cycle types (`Far` holds `back`). */
async function cyclic(back: "near" | "middle" = "near", trusted = true) {
	return relayed({
		trusted,
		server: (h) => {
			h.serve(Near, ({ session }, _principal, self) => ({ n: self.get(Far, { session }).n }));
			h.serve(Middle, ({ session }, _principal, self) => ({ n: self.get(Hub, { session }).n }));
			h.serve(Hub, ({ session }, self) => ({ n: self.get(Far, { session }).n }));
		},
		worker: (h) => {
			h.serve(Far, ({ session }, _principal, self) => ({
				n: back === "near" ? self.get(Near, { session }).n : self.get(Middle, { session }).n,
			}));
			h.serve(Loop, ({ here, there }, _principal, self) => ({ n: self.get(Loop, { here: there, there: here }).n }));
		},
	});
}

describe("cycles across hosts (Q5)", () => {
	it("refuse a hold whose chain names the activation it would bind: server → worker → server", async () => {
		const { tab, errors } = await cyclic();
		const error = await rejection(tab.get(Near, { session: "S1" }, context));
		// The worker's hold back acts as the worker (upward boundary): it meets the cycle one turn later, at that
		// principal's `Near`.
		const message = "dependency cycle: app.near(S1) → … → app.near(S1)";
		expect(error).toEqual({ code: "invalid", reason: "cycle", message });
		// Proposal: every object on the cycle fails broken with the same error, none transient (nothing retries it).
		const failed = new Set(failures([...errors.server, ...errors.worker]));
		expect([...failed].sort()).toEqual(["app.far(S1): broken", "app.near(S1): broken"]);
	});

	it("find a cycle closed on one host through another: server → worker → server, then a local get", async () => {
		const { server } = await cyclic("middle");
		const error = await rejection(server.get(Hub, { session: "S1" }, context));
		expect(error).toEqual({
			code: "invalid",
			reason: "cycle",
			message: "dependency cycle: app.hub(S1) → … → app.middle(S1) → app.hub(S1)",
		});
	});

	it("carry the chain through a relay (race 7): worker → server → worker → server → worker", async () => {
		const { tab, errors } = await cyclic();
		const error = await rejection(tab.get(Loop, { here: "S1", there: "S2" }, context));
		expect(error).toMatchObject({ code: "invalid", reason: "cycle" });
		expect([...new Set(failures(errors.worker))].sort()).toEqual([
			"app.loop(S1|S2): broken",
			"app.loop(S2|S1): broken",
		]);
	});

	it("drop the chain from holds arriving on untrusted links, and send none for holds made outside an activation", async () => {
		const workers: RawPeer[] = [];
		const relay = await relayed({ resolve: rawWorkers(workers) });
		const [a, b] = memoryLinkPair();
		relay.server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
		const tab = new RawPeer(b);
		const forged = "0190f5a2-7c3e-7d4a-9b1c-2d3e4f5a6b7c";
		tab.send({ ...farHold(0), chain: [forged] });
		await transported();
		await transported();
		const held = await workers[0]!.next("hold");
		expect(held.chain).toBeUndefined();
		relay.tab.hold(Far, { session: "S1" }, context);
		expect((await workers[0]!.next("hold")).chain).toBeUndefined();
	});

	it("never match a restarted object: its new instance has a new id (race 8)", async () => {
		// The raw worker holds `Near` on the server itself (as the worker), whose activation holds `Far` back with its
		// chain. The raw worker never binds `Far`.
		const { worker } = await nearBehindRawWorker();
		const chainOf = async () => (await worker.next("hold")).chain!;
		worker.send(nearHold(0));
		const [old] = await chainOf();
		// Released: that instance ends. The next hold makes a new instance with a new id.
		worker.send({ kind: "release", hold: 0 });
		worker.send(nearHold(1));
		const [renewed] = await chainOf();
		expect(renewed).not.toBe(old);
		// A hold naming the old instance binds to the new one (it is pending there); one naming the new one is a cycle.
		worker.send({ ...nearHold(2), chain: [old!] });
		worker.send({ ...nearHold(3), chain: [renewed!] });
		const failed = await worker.next("failed");
		expect(failed).toMatchObject({
			hold: 3,
			cause: { kind: "broken", error: { kind: "chord", error: { reason: "cycle" } } },
		});
		await transported();
		expect(worker.received.filter((message) => message.kind === "failed")).toEqual([]);
	});

	it("keep the last 32 entries of a longer chain: the oldest is dropped (a longer cycle goes undetected)", async () => {
		const { worker } = await nearBehindRawWorker();
		const forged = Array.from(
			{ length: 32 },
			(_, index) => `0190f5a2-7c3e-7d4a-9b1c-${String(index).padStart(12, "0")}`,
		);
		worker.send({ ...nearHold(0), chain: forged });
		const { chain } = await worker.next("hold");
		expect(chain).toHaveLength(32);
		expect(chain!.slice(0, 31)).toEqual(forged.slice(1));
		expect(forged).not.toContain(chain![31]);
	});

	it("miss a cycle entering an activation that started already (documented limitation): both wait, transient", async () => {
		const { relay, worker } = await nearBehindRawWorker();
		// The server's `Near` activates for the tab and holds `Far` with its chain.
		const getting = rejection(relay.tab.get(Near, { session: "S1" }, context, { readyTimeout: 100 }));
		const { chain } = await worker.next("hold");
		// The worker's own activation, started at the same moment, holds that `Near` back with a chain of its own.
		worker.send({ ...nearHold(0), chain: ["0190f5a2-7c3e-7d4a-9b1c-000000000001"] });
		await transported();
		expect(chain).toHaveLength(1);
		expect(worker.received.filter((message) => message.kind === "failed")).toEqual([]);
		expect(await getting).toMatchObject({ code: "unavailable" });
	});

	it("keep no object, and so no chain, once released (GC)", async () => {
		const refs = await (async () => {
			const made = attempted.length;
			const { tab, server } = await cyclic();
			await rejection(tab.get(Near, { session: "S1" }, context));
			await transported();
			const refs = attempted.slice(made);
			expect(refs.length).toBeGreaterThanOrEqual(4);
			await tab.close(context);
			await server.close(context);
			return refs;
		})();
		await expectCollected(...refs);
	});
});
