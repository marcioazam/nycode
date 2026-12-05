// Cancellation of HTTP requests.

import { describe, expect, it } from "vitest";
import { withAbortSignal } from "../../../../src/context/index.ts";
import { defineFacet } from "../../../../src/host/index.ts";
import { Authenticators } from "../../../../src/node/http/index.ts";
import { context, contributing, served, type TestPrincipal } from "../support.ts";
import { LOOPBACK, loopback, sleepThen, whoami } from "./http-test-support.ts";

describe("cancellation", () => {
	// Sol's second recheck C: after cancellation the chain still started the next authenticator.
	it("starts no further authenticator once close sealed the request", async () => {
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		let later = 0;
		const server = await served(
			{
				"@app/r": contributing({
					routes: { "GET /": { public: true, handler: async () => ({ kind: "html", body: "ok" }) } },
				}),
				"@app/z-later": defineFacet<TestPrincipal>((_host, self) =>
					self.contribute(Authenticators, () => {
						later++;
						return { kind: "owner" };
					}),
				),
			},
			{
				config: { listen: undefined, closeTimeout: 10 },
				authenticate: async () => {
					entered.resolve();
					await gate.promise;
					return undefined;
				},
			},
		);
		const answer = server.http.fetch(loopback("/"), LOOPBACK);
		await entered.promise;
		await server.http.close(context);
		expect((await answer).status).toBe(503);
		gate.resolve();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(later).toBe(0);
		await server.close();
	});

	it("asks no authenticator for a request aborted before it arrived", async () => {
		let calls = 0;
		const server = await served(
			{
				"@app/r": contributing({
					routes: { "GET /": { public: true, handler: async () => ({ kind: "html", body: "ok" }) } },
				}),
			},
			{
				config: { listen: undefined },
				authenticate: () => {
					calls++;
					return undefined;
				},
			},
		);
		await server.http.fetch(loopback("/", { signal: AbortSignal.abort() }), LOOPBACK);
		expect(calls).toBe(0);
		await server.close();
	});

	// Sol's third recheck: a request aborted while its route returned the `bytes` description got a stream born sealed,
	// which never errored; the request never finished.
	it.each([
		"inside the route",
		"after the route returned",
	] as const)("ends a request whose bytes Response was born sealed (aborted %s)", async (when) => {
		const abort = new AbortController();
		const entered = Promise.withResolvers<void>();
		let reads = 0;
		let bornSealed: boolean | undefined;
		const server = await served(
			{
				"@app/b": contributing({
					routes: {
						"GET /": {
							public: true,
							handler: async (_request, ctx) => {
								entered.resolve();
								if (when === "inside the route") abort.abort(new Error("client gone"));
								bornSealed = ctx.abortSignal?.aborted;
								return {
									kind: "bytes",
									mime: "application/octet-stream",
									read: async () => {
										reads++;
										return new Uint8Array([1]);
									},
								};
							},
						},
					},
				}),
			},
			{ config: { listen: undefined, closeTimeout: 1_000 } },
		);
		const answer = server.http.fetch(loopback("/", { signal: abort.signal }), LOOPBACK);
		await entered.promise;
		if (when === "after the route returned") abort.abort(new Error("client gone"));
		await answer;
		await new Promise((resolve) => setImmediate(resolve));
		const started = Date.now();
		await server.http.close(context);
		expect([Date.now() - started < 500, reads, bornSealed]).toEqual([true, 0, when === "inside the route"]);
		await server.close();
	});

	// Sol's second recheck B: an aborted `Response` nobody touched again kept its request: close waited its bound.
	it("ends a request whose bytes Response was aborted and dropped without another read", async () => {
		const server = await served(
			{
				"@app/b": contributing({
					routes: {
						"GET /": {
							public: true,
							handler: async () => ({
								kind: "bytes",
								mime: "application/octet-stream",
								read: async () => new Uint8Array([1]),
							}),
						},
					},
				}),
			},
			{ config: { listen: undefined, closeTimeout: 1_000 } },
		);
		const abort = new AbortController();
		await server.http.fetch(loopback("/", { signal: abort.signal }), LOOPBACK);
		abort.abort(new Error("client gone"));
		await new Promise((resolve) => setImmediate(resolve));
		const started = Date.now();
		await server.http.close(context);
		expect(Date.now() - started).toBeLessThan(500);
		await server.close();
	});

	// Astra's recheck R4, Sol's N1: a close before the first resolution started a stopped watch; its throw ended the process.
	it("a close before load leaves nothing running: the early request answers 503", async () => {
		const server = await served({}, { load: false, config: { listen: undefined } });
		const waiting = server.http.fetch(loopback("/x"), LOOPBACK);
		await server.http.close(withAbortSignal(AbortSignal.abort(), context));
		await server.load();
		expect((await waiting).status).toBe(503);
		await new Promise((resolve) => setTimeout(resolve, 50));
		await server.close();
	});

	it("a close while the first request resolves the registries starts no follow", async () => {
		const server = await served({ "@app/who": whoami }, { config: { listen: undefined, closeTimeout: 10 } });
		const pending = server.http.fetch(loopback("/whoami"), LOOPBACK);
		await server.http.close(withAbortSignal(AbortSignal.timeout(20), context));
		expect([200, 503]).toContain((await pending).status);
		await new Promise((resolve) => setTimeout(resolve, 50));
		await server.close();
	});

	// Sol's recheck N9.
	it("a close whose context is aborted already does not wait", async () => {
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const server = await served(
			{
				"@app/wait": contributing({
					routes: {
						"GET /wait": {
							public: true,
							handler: async () => {
								entered.resolve();
								await gate.promise;
								return { kind: "html", body: "done" };
							},
						},
					},
				}),
			},
			{ config: { listen: undefined, closeTimeout: 1000 } },
		);
		const answer = server.http.fetch(loopback("/wait"), LOOPBACK);
		await entered.promise;
		const started = Date.now();
		await server.http.close(withAbortSignal(AbortSignal.abort(), context));
		expect(Date.now() - started).toBeLessThan(500);
		gate.resolve();
		await answer;
		await server.close();
	});

	// Sol's recheck N5: an authenticator ignoring its signal kept fetch pending after close returned.
	it("close settles a request whose authenticator ignores its signal (503)", async () => {
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const server = await served(
			{
				"@app/r": contributing({
					routes: { "GET /": { public: true, handler: async () => ({ kind: "html", body: "ok" }) } },
				}),
			},
			{
				config: { listen: undefined, closeTimeout: 10 },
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
		const settled = await Promise.race([answer.then((response) => response.status), sleepThen(30, "pending")]);
		expect(settled).toBe(503);
		gate.resolve();
		await server.close();
	});

	// Astra's recheck R2, Sol's N3: a held `Response` went on calling `read` after its scope was sealed.
	it.each(["the request aborted", "the component closed"] as const)("reads no bytes after %s", async (kind) => {
		let reads = 0;
		let readAfterSeal = false;
		const abort = new AbortController();
		const server = await served(
			{
				"@app/bytes": contributing({
					routes: {
						"GET /stream": {
							public: true,
							handler: async () => ({
								kind: "bytes",
								mime: "application/octet-stream",
								read: async (_offset, _length, ctx) => {
									reads++;
									readAfterSeal ||= ctx.abortSignal?.aborted ?? false;
									return new Uint8Array([reads]);
								},
							}),
						},
					},
				}),
			},
			{ config: { listen: undefined, closeTimeout: 10 } },
		);
		const response = await server.http.fetch(loopback("/stream", { signal: abort.signal }), LOOPBACK);
		const reader = response.body!.getReader();
		await reader.read();
		if (kind === "the request aborted") abort.abort(new Error("client gone"));
		else await server.http.close(context);
		await new Promise((resolve) => setImmediate(resolve));
		await expect(reader.read()).rejects.toThrow();
		expect({ reads, readAfterSeal }).toEqual({ reads: 1, readAfterSeal: false });
		await server.close();
	});

	// Sol's recheck N4.
	it("a body that errors after valid JSON fails the request (400); the route's side effect never runs", async () => {
		let writes = 0;
		const server = await served(
			{
				"@app/body": contributing({
					routes: {
						"POST /body": {
							public: true,
							handler: async (request) => {
								const value = await request.json();
								writes++;
								return { kind: "json", value };
							},
						},
					},
				}),
			},
			{ config: { listen: undefined } },
		);
		let pulls = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (pulls++ === 0) controller.enqueue(new TextEncoder().encode("{}"));
				else controller.error(new Error("incoming body checksum failed"));
			},
		});
		const init = { method: "POST", body, duplex: "half" as const };
		const response = await server.http.fetch(loopback("/body", init), LOOPBACK);
		expect([response.status, writes]).toEqual([400, 0]);
		await server.close();
	});
});
