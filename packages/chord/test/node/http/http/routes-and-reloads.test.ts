// HTTP routes and failing wraps, reloads and close, mounting.

import { describe, expect, it } from "vitest";
import type { Ctx } from "../../../../src/host/index.ts";
import { HttpFailure } from "../../../../src/node/http/index.ts";
import { context, contributing, send, served } from "../support.ts";
import { LOOPBACK, loopback, whoami } from "./http-test-support.ts";

describe("routes and wraps failing", () => {
	it("answers a throwing route 500 without its message, a throwing wrap 500 naming its plugin, an HttpFailure its status", async () => {
		const server = await served({
			"@app/a": contributing({
				routes: {
					"GET /throws": {
						public: true,
						handler: async () => {
							throw new Error("secret");
						},
					},
					"GET /failure": {
						public: true,
						handler: async () => {
							throw new HttpFailure(422, "no");
						},
					},
				},
			}),
			"@app/b": contributing({
				routes: { "GET /wrapped": { public: true, handler: async () => ({ kind: "json", value: 1 }) } },
				wraps: [
					{
						name: "broken",
						phase: "headers",
						wrap: async () => {
							throw new Error("wrap");
						},
					},
				],
			}),
		});
		const thrown = await send(server.port, "GET", "/throws");
		expect([thrown.status, thrown.body.toString()]).toEqual([500, "Internal Server Error"]);
		expect((await send(server.port, "GET", "/failure")).status).toBe(422);
		expect((await send(server.port, "GET", "/wrapped")).status).toBe(500);
		expect(server.errors).toMatchObject([
			{ kind: "route_failed", pattern: "GET /throws", plugin: "@app/a", error: { message: "secret" } },
			{ kind: "wrap_failed", name: "broken", plugin: "@app/b", error: { message: "wrap" } },
		]);
		await server.close();
	});

	it("runs wraps outermost first around the route, in its request's scope", async () => {
		const order: string[] = [];
		const server = await served({
			"@app/a": contributing({
				routes: {
					"GET /r": {
						public: true,
						handler: async (_request, ctx) => {
							order.push(`route as ${ctx.principal?.kind ?? "anonymous"}`);
							return { kind: "json", value: 1 };
						},
					},
				},
				wraps: [
					{
						name: "inner",
						phase: "transform",
						wrap: async (request, next) => {
							order.push("transform");
							return next(request);
						},
					},
					{
						name: "outer",
						phase: "observe",
						wrap: async (request, next) => {
							order.push("observe");
							const response = await next(request);
							return { ...response, headers: { "X-Observed": "1" } };
						},
					},
				],
			}),
		});
		const answer = await send(server.port, "GET", "/r", { headers: { "x-principal": "owner" } });
		expect([order, answer.headers["x-observed"]]).toEqual([["observe", "transform", "route as owner"], "1"]);
		await server.close();
	});
});

describe("reloads and close", () => {
	it("a reload swapping a route leaves a running request on the old router; the next uses the new one", async () => {
		const gate = Promise.withResolvers<void>();
		const runs = Promise.withResolvers<void>();
		const old = contributing({
			routes: {
				"GET /v": {
					public: true,
					handler: async () => {
						runs.resolve();
						await gate.promise;
						return { kind: "html", body: "old" };
					},
				},
			},
		});
		const server = await served({ "@app/v": old });
		const running = send(server.port, "GET", "/v");
		// Running on the old router before the reload: a fixed wait can lose that race on a slow machine.
		await runs.promise;
		const next = contributing({
			routes: { "GET /v": { public: true, handler: async () => ({ kind: "html", body: "new" }) } },
		});
		await server.host.reload(server.facets({ "@app/v": next }), context);
		expect((await send(server.port, "GET", "/v")).body.toString()).toBe("new");
		gate.resolve();
		expect((await running).body.toString()).toBe("old");
		await server.close();
	});

	it("close refuses new requests (503), waits for running ones up to closeTimeout, then seals them (503)", async () => {
		let sealed: AbortSignal | undefined;
		// Both routes running before close begins: a fixed wait lost the race on a slow CI runner (459edb38d), where
		// /stuck arrived after close began, was refused at once and never ran. /quick ends when the test lets it, in the
		// task that began the close: before any timer, the close's 100 ms included (it slept 30 ms, which a loaded
		// machine stretched past the close's bound: sealed, 503; ERNDL-1412).
		const quickRuns = Promise.withResolvers<void>();
		const quickEnds = Promise.withResolvers<void>();
		const stuckRuns = Promise.withResolvers<void>();
		const server = await served(
			{
				"@app/slow": contributing({
					routes: {
						"GET /quick": {
							public: true,
							handler: async () => {
								quickRuns.resolve();
								await quickEnds.promise;
								return { kind: "html", body: "done" };
							},
						},
						"GET /stuck": {
							public: true,
							handler: async (_request, ctx: Ctx) => {
								sealed = ctx.abortSignal;
								stuckRuns.resolve();
								return new Promise(() => {});
							},
						},
					},
				}),
			},
			{ config: { listen: { host: "127.0.0.1", port: 0 }, closeTimeout: 100 } },
		);
		const quick = send(server.port, "GET", "/quick");
		const stuck = send(server.port, "GET", "/stuck");
		await Promise.all([quickRuns.promise, stuckRuns.promise]);
		const closing = server.http.close(context);
		quickEnds.resolve();
		expect((await server.http.fetch(loopback("/quick"), LOOPBACK)).status).toBe(503);
		expect((await quick).body.toString()).toBe("done");
		await closing;
		expect(sealed?.aborted).toBe(true);
		await server.host.close(context);
		expect((await stuck).status).toBe(503);
		await expect(send(server.port, "GET", "/quick")).rejects.toThrow();
	});

	// Astra's build review: a request authenticating when close began ran its route afterwards.
	it("never runs a route for a request still authenticating when close sealed it", async () => {
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		let calls = 0;
		const server = await served(
			{
				"@app/r": contributing({
					routes: {
						"GET /": {
							public: true,
							handler: async () => {
								calls++;
								return { kind: "json", value: 1 };
							},
						},
					},
				}),
			},
			{
				config: { listen: { host: "127.0.0.1", port: 0 }, closeTimeout: 20 },
				authenticate: async () => {
					entered.resolve();
					await gate.promise;
					return { kind: "owner" };
				},
			},
		);
		const answer = server.http.fetch(loopback("/"), LOOPBACK);
		await entered.promise;
		await server.http.close(context);
		gate.resolve();
		expect([(await answer).status, calls]).toEqual([503, 0]);
		await server.close();
	});
});

describe("mounting", () => {
	it("without a connection a request is never local", async () => {
		const server = await served({ "@app/who": whoami }, { config: { listen: undefined } });
		expect((await server.http.fetch(loopback("/whoami"))).status).toBe(403);
		await server.close();
	});
});
