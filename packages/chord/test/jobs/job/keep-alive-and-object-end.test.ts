// A job's keep-alive, and a job at its object's end.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { arr, obj, remote, str, unknown } from "../../../src/contracts/index.ts";
import { createHost, defineFacet, type HostError, untilAborted } from "../../../src/host/index.ts";
import { defineJob, type JobHandle, type Run } from "../../../src/jobs/index.ts";
import { type Link, memoryLinkPair } from "../../../src/link/index.ts";
import { loaded, Server, type TestPrincipal } from "../../support/hosts.ts";
import { transported } from "../../support/links.ts";
import { flushed, rejection } from "../../support/observation.ts";
import { declared, Echo, gated, Item, Log } from "./job-test-support.ts";

describe("keep-alive", () => {
	it("keeps an object without holders while runs run, and ends it after the last one and its linger", async () => {
		const gate = Promise.withResolvers<void>();
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		let ended = false;
		const { host } = await loaded((h) =>
			h.serve(
				Item,
				(_, self) => {
					job = self.job(Echo, { run: gated(gate.promise) });
					self.onLive(async (ctx) => {
						await untilAborted(ctx);
						ended = true;
					});
					return { log: self.document(Log) };
				},
				{ linger: 20 },
			),
		);
		const item = await host.get(Item, { id: 1 }, context);
		await job!.start({ text: "a" }, context);
		expect(host.activity.value.jobs).toBe(1);
		expect(host.references(Item).value).toHaveLength(1);
		item.release();
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(ended).toBe(false);
		expect(host.references(Item).value).toHaveLength(0);
		expect(host.activity.value).toMatchObject({ jobs: 1, lingering: 0 });
		gate.resolve();
		await flushed();
		expect(host.activity.value).toMatchObject({ jobs: 0, lingering: 1 });
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(ended).toBe(true);
		expect(host.activity.value).toMatchObject({ jobs: 0, lingering: 0 });
	});

	it("keeps an object whose last run's finish chains another job: the chained run runs, then the object ends", async () => {
		const A = defineJob("app.a", { version: 1, args: obj({ text: str() }), result: str() });
		const events: string[] = [];
		let a: JobHandle<{ text: string }, string, undefined> | undefined;
		let chained: Run<unknown> | undefined;
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				self.open(
					async () => null,
					() => void events.push("object ended"),
				);
				const b = self.job(Echo, {
					run: async ({ text }) => {
						await new Promise((resolve) => setTimeout(resolve, 10));
						events.push(`b ran ${text}`);
						return text;
					},
				});
				a = self.job(A, {
					run: async ({ text }) => text,
					finish: async (_outcome, tx) => {
						chained = tx.start(b, { text: "chained" });
					},
				});
				return { log: self.document(Log) };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		await a!.start({ text: "x" }, context);
		item.release();
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(await chained!.outcome(context)).toMatchObject({ kind: "done", result: "chained" });
		expect(events).toEqual(["b ran chained", "object ended"]);
		expect(host.activity.value.jobs).toBe(0);
	});

	it("keeps an object whose last reference goes while its start's commit publishes (a link closing as it sends)", async () => {
		const View = remote("app.view", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { running: arr(unknown()) },
		});
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		let ran = false;
		const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(View, (_, _principal, self) => {
				job = self.job(Echo, {
					run: async ({ text }) => {
						ran = true;
						return text;
					},
				});
				// The running list as a state member, so the start's commit sends a state message.
				return { running: job.running as never };
			}),
		);
		await server.load([{ name: "@test/app", facet }], context);
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		let closeOnSend = false;
		// The server's end of the link closes while it sends: the client's hold, the last reference, goes at once.
		const failing: Link = {
			send: (message) => {
				if (!closeOnSend) return a.send(message);
				closeOnSend = false;
				a.close();
			},
			onMessage: (listener) => a.onMessage(listener),
			close: () => a.close(),
			onClose: (listener) => a.onClose(listener),
		};
		server.accept(failing, { principal: { kind: "owner" } }, context);
		client.connect(b, { principal: { kind: "server" } }, context);
		await client.get(View, {}, context);
		await transported();
		closeOnSend = true;
		const run = await job!.start({ text: "a" }, context);
		expect(await run.outcome(context)).toMatchObject({ kind: "done", result: "a" });
		expect(ran).toBe(true);
		await client.close(context);
		await server.close(context);
	});

	it("drops blocked runs, reported, when the object ends after its last run", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 0 });
		try {
			let job: JobHandle<{ text: string }, string, undefined> | undefined;
			const errors: HostError[] = [];
			const host = createHost({ onError: (error) => errors.push(error) });
			const facet = defineFacet((h) =>
				h.serve(Item, (_, self) => {
					job = self.job(Echo, {
						run: async ({ text }) => text,
						finish: async () => {
							throw new Error("stuck");
						},
					});
					return { log: self.document(Log) };
				}),
			);
			await host.load([{ name: "@test/app", facet }], context);
			const item = await host.get(Item, { id: 1 }, context);
			const run = await job!.start({ text: "a" }, context);
			item.release();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(errors.map((error) => error.kind)).toEqual([...Array(5).fill("job_finish_failed"), "job_dropped"]);
			expect(await rejection(run.outcome(context))).toMatchObject({ code: "released" });
			expect(host.activity.value.jobs).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a lingering object when a run starts during its linger", async () => {
		const gate = Promise.withResolvers<void>();
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		const { host } = await loaded((h) =>
			h.serve(
				Item,
				(_, self) => {
					job = self.job(Echo, { run: gated(gate.promise) });
					return { log: self.document(Log) };
				},
				{ linger: 20 },
			),
		);
		(await host.get(Item, { id: 1 }, context)).release();
		expect(host.activity.value.lingering).toBe(1);
		const run = await job!.start({ text: "a" }, context);
		expect(host.activity.value).toMatchObject({ jobs: 1, lingering: 0 });
		await new Promise((resolve) => setTimeout(resolve, 40));
		gate.resolve();
		expect((await run.outcome(context)).kind).toBe("done");
	});
});

describe("object end", () => {
	type Revocation = { session: string };
	const Jobs = remote("app.jobs", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: {},
	});

	it("revocation (R11): runs' signals fire with the end's error, the drain waits for them, no finish", async () => {
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		const finished: string[] = [];
		let reason: unknown;
		const server = createHost<TestPrincipal, Revocation>({
			address: Server(),
			principal: { kind: "server" },
			revokedBy: (p) => (p.kind === "guest" ? [{ session: p.session }] : []),
			onError: () => {},
		});
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(Jobs, (_, _principal, self) => {
				job = self.job(Echo, {
					run: async ({ text }, ctx) => {
						await untilAborted(ctx);
						reason = ctx.abortSignal?.reason;
						await new Promise((resolve) => setTimeout(resolve, 10));
						finished.push("run stopped");
						return text;
					},
					finish: async () => void finished.push("finish"),
				});
				return {};
			}),
		);
		await server.load([{ name: "@test/app", facet }], context);
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "guest", session: "S1" } }, context);
		client.connect(b, { principal: { kind: "server" } }, context);
		await client.get(Jobs, {}, context);
		const run = await job!.start({ text: "a" }, context);
		await flushed();
		server.revoke({ session: "S1" }, context);
		await flushed();
		expect(reason).toMatchObject({ code: "forbidden", reason: "revoked" });
		expect(await rejection(run.outcome(context))).toMatchObject({ code: "forbidden", reason: "revoked" });
		await new Promise((resolve) => setTimeout(resolve, 30));
		await transported();
		expect(finished).toEqual(["run stopped"]);
		expect(server.activity.value.jobs).toBe(0);
		await client.close(context);
		await server.close(context);
	});

	it("drains a run that ends its own object before its first await: its natives stay open until it stops", async () => {
		let job: JobHandle<{ text: string }, string, undefined> | undefined;
		const gate = Promise.withResolvers<void>();
		const events: string[] = [];
		const server = createHost<TestPrincipal, Revocation>({
			address: Server(),
			principal: { kind: "server" },
			revokedBy: (p) => (p.kind === "guest" ? [{ session: p.session }] : []),
			onError: () => {},
		});
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(Jobs, (_, _principal, self) => {
				self.open(
					async () => null,
					() => void events.push("native closed"),
				);
				job = self.job(Echo, {
					run: async ({ text }) => {
						server.revoke({ session: "S1" }, context);
						await gate.promise;
						events.push("run stopped");
						return text;
					},
				});
				return {};
			}),
		);
		await server.load([{ name: "@test/app", facet }], context);
		const client = createHost<TestPrincipal>({ onError: () => {} });
		await client.load([], context);
		const [a, b] = memoryLinkPair();
		server.accept(a, { principal: { kind: "guest", session: "S1" } }, context);
		client.connect(b, { principal: { kind: "server" } }, context);
		await client.get(Jobs, {}, context);
		const run = rejection((await job!.start({ text: "a" }, context)).outcome(context));
		await flushed();
		expect(events).toEqual([]);
		gate.resolve();
		await flushed();
		expect(events).toEqual(["run stopped", "native closed"]);
		expect(await run).toMatchObject({ code: "forbidden", reason: "revoked" });
		await client.close(context);
		await server.close(context);
	});

	it("host.close: signals fire, close waits for the run (drain), no finish, waiters rejected released", async () => {
		const finished: string[] = [];
		const { job, host } = await declared(Echo, () => ({
			run: async ({ text }, ctx) => {
				await untilAborted(ctx);
				await new Promise((resolve) => setTimeout(resolve, 10));
				finished.push("run stopped");
				return text;
			},
			finish: async () => void finished.push("finish"),
		}));
		const run = await job.start({ text: "a" }, context);
		await flushed();
		const waiting = rejection(run.outcome(context));
		await host.close(context);
		expect(finished).toEqual(["run stopped"]);
		expect(await waiting).toMatchObject({ code: "released" });
	});
});
