// HTTP answers, GC, and request spans.

import { InMemoryTelemetryContext, type TelemetryCarrier, type TelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { ChordError } from "../../../../src/data/index.ts";
import { expectCollected } from "../../../support/observation.ts";
import { contributing, send, served } from "../support.ts";
import { LOOPBACK, loopback } from "./http-test-support.ts";

describe("answers", () => {
	// Sol's recheck N8: `Response` threw on a body for these statuses.
	it.each([204, 205, 304])("answers %s without a body", async (status) => {
		const server = await served(
			{
				"@app/s": contributing({
					routes: { "GET /": { public: true, handler: async () => ({ kind: "json", value: null, status }) } },
				}),
			},
			{ config: { listen: undefined } },
		);
		const response = await server.http.fetch(loopback("/"), LOOPBACK);
		expect([response.status, response.body, response.headers.has("content-length")]).toEqual([status, null, false]);
		await server.close();
	});

	// Fable's recheck N3: the kernel's `forbidden` reached the client as a reported 500.
	it("answers a forbidden escaping a route 403, unreported", async () => {
		const server = await served(
			{
				"@app/r": contributing({
					routes: {
						"GET /": {
							public: true,
							handler: async () => {
								throw new ChordError({ code: "forbidden", message: "no" });
							},
						},
					},
				}),
			},
			{ config: { listen: undefined } },
		);
		expect((await server.http.fetch(loopback("/"), LOOPBACK)).status).toBe(403);
		expect(server.errors).toEqual([]);
		await server.close();
	});

	// Opus's recheck R2: one value per header name allowed one cookie per response.
	it("sends several Set-Cookie headers", async () => {
		const server = await served({
			"@app/r": contributing({
				routes: {
					"GET /": {
						public: true,
						handler: async () => ({ kind: "json", value: 1, headers: { "Set-Cookie": ["a=1", "b=2"] } }),
					},
				},
			}),
		});
		expect((await send(server.port, "GET", "/")).headers["set-cookie"]).toEqual(["a=1", "b=2"]);
		const fetched = await server.http.fetch(
			new Request(`http://127.0.0.1:${server.port}/`, { headers: { host: `127.0.0.1:${server.port}` } }),
			{ localAddress: "127.0.0.1", localPort: server.port },
		);
		expect(fetched.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
		await server.close();
	});
});

describe("GC", () => {
	// Sol's second recheck B, her GC probe: 8 of 8 such requests kept their scopes.
	it("collects the scopes of aborted bytes Responses dropped without another read", async () => {
		const refs: WeakRef<object>[] = [];
		const server = await served(
			{
				"@app/b": contributing({
					routes: {
						"GET /": {
							public: true,
							handler: async (_request, ctx) => {
								refs.push(new WeakRef(ctx));
								return {
									kind: "bytes",
									mime: "application/octet-stream",
									read: async () => new Uint8Array([1]),
								};
							},
						},
					},
				}),
			},
			{ config: { listen: undefined } },
		);
		for (let i = 0; i < 8; i++) {
			const abort = new AbortController();
			await server.http.fetch(loopback("/", { signal: abort.signal }), LOOPBACK);
			abort.abort(new Error("client gone"));
		}
		await expectCollected(...refs);
		await server.close();
	});

	it("collects the scopes of bytes Responses born sealed (aborted while the route returned)", async () => {
		const refs: WeakRef<object>[] = [];
		const aborts: AbortController[] = [];
		const server = await served(
			{
				"@app/b": contributing({
					routes: {
						"GET /": {
							public: true,
							handler: async (_request, ctx) => {
								refs.push(new WeakRef(ctx));
								aborts.at(-1)?.abort(new Error("client gone"));
								return {
									kind: "bytes",
									mime: "application/octet-stream",
									read: async () => new Uint8Array([1]),
								};
							},
						},
					},
				}),
			},
			{ config: { listen: undefined } },
		);
		// In a function of its own: the test's frame keeps no last request.
		const fetchAborted = async (): Promise<void> => {
			const abort = new AbortController();
			aborts.push(abort);
			await server.http.fetch(loopback("/", { signal: abort.signal }), LOOPBACK);
		};
		for (let i = 0; i < 8; i++) await fetchAborted();
		aborts.length = 0;
		await expectCollected(...refs);
		await server.close();
	});

	it("collects requests' scopes and requests once answered", async () => {
		const refs: WeakRef<object>[] = [];
		const server = await served({
			"@app/a": contributing({
				routes: {
					"GET /r": {
						public: true,
						handler: async (request, ctx) => {
							refs.push(new WeakRef(ctx), new WeakRef(request));
							return { kind: "json", value: 1 };
						},
					},
				},
			}),
		});
		for (let i = 0; i < 5; i++) await send(server.port, "GET", "/r");
		await expectCollected(...refs);
		await server.close();
	});
});

describe("request spans (slice 9)", () => {
	/** An adapter reading a W3C `traceparent` as the carrier of `parent`, its first span. */
	class W3cTelemetry extends InMemoryTelemetryContext {
		parent: TelemetryCarrier | undefined;
		readonly extracted: (TelemetryCarrier | undefined)[] = [];

		override extract(carrier: TelemetryCarrier | undefined): TelemetryContext {
			this.extracted.push(carrier);
			if (carrier?.traceparent !== TRACEPARENT || this.parent === undefined) return super.extract(carrier);
			return super.extract(this.parent);
		}
	}

	const TRACEPARENT = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

	const items = contributing({
		routes: {
			"GET /items/:id": {
				public: true,
				handler: (_request, ctx) => ctx.trace("app.lookup", {}, async () => ({ kind: "json", value: 1 })),
			},
			"GET /broken": {
				public: true,
				handler: async () => {
					throw new Error("bug");
				},
			},
		},
		relays: [
			{
				name: "radius",
				verify: (request) =>
					request.headers.get("x-relay") === "secret" ? { origin: "https://me.relay.example" } : undefined,
			},
		],
	});

	it("traces a routed request: its method, route pattern and status, never its path; its handler's ctx under it", async () => {
		const telemetry = new W3cTelemetry();
		const server = await served({ "@app/items": items }, { config: { telemetry } });
		expect((await send(server.port, "GET", "/items/secret-id")).status).toBe(200);
		expect((await send(server.port, "GET", "/broken")).status).toBe(500);
		expect((await send(server.port, "GET", "/nowhere")).status).toBe(404);
		await server.close();
		const requests = telemetry.getSpans().filter(({ name }) => name === "chord.http");
		expect(requests.map(({ attributes, parentId, status }) => [attributes, parentId, status.status])).toEqual([
			[{ "chord.host": "client", method: "GET", route: "GET /items/:id", status: 200 }, null, "ok"],
			[{ "chord.host": "client", method: "GET", route: "GET /broken", status: 500 }, null, "error"],
		]);
		expect(JSON.stringify(telemetry.getSpans())).not.toContain("secret-id");
		const lookup = telemetry.getSpans().find(({ name }) => name === "app.lookup")!;
		expect(lookup.parentId).toBe(requests[0]!.id);
	});

	it("continues a W3C traceparent only from a request a contributed relay verified", async () => {
		const telemetry = new W3cTelemetry();
		const parent = await telemetry.startSpan({ name: "edge" }, (span) => telemetry.inject(span));
		telemetry.parent = parent;
		const server = await served({ "@app/items": items }, { config: { telemetry } });
		const headers = { traceparent: TRACEPARENT, "x-forwarded-for": "203.0.113.9", "x-relay": "secret" };
		expect((await send(server.port, "GET", "/items/1", { headers })).status).toBe(200);
		expect((await send(server.port, "GET", "/items/2", { headers: { traceparent: TRACEPARENT } })).status).toBe(200);
		await server.close();
		const spans = telemetry.getSpans();
		const edge = spans.find(({ name }) => name === "edge")!;
		expect(spans.filter(({ name }) => name === "chord.http").map(({ parentId }) => parentId)).toEqual([
			edge.id,
			null,
		]);
	});

	it("takes a relayed traceparent and tracestate only within their bounds and printable (review L2)", async () => {
		const telemetry = new W3cTelemetry();
		const server = await served({ "@app/items": items }, { config: { telemetry } });
		const relay = { "x-forwarded-for": "203.0.113.9", "x-relay": "secret" };
		const get = (headers: Record<string, string>) =>
			send(server.port, "GET", "/items/1", { headers: { ...relay, ...headers } });
		expect((await get({ traceparent: TRACEPARENT, tracestate: "a=1, b=2" })).status).toBe(200);
		expect((await get({ traceparent: `00-${"a".repeat(300)}` })).status).toBe(200);
		expect((await get({ traceparent: TRACEPARENT, tracestate: "s".repeat(513) })).status).toBe(200);
		await server.close();
		expect(telemetry.extracted).toEqual([
			{ traceparent: TRACEPARENT, tracestate: "a=1, b=2" },
			{ traceparent: TRACEPARENT },
		]);
	});
});
