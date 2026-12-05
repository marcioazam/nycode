// HTTP startup, the Host and principals, deny by default, default headers.

import { describe, expect, it, vi } from "vitest";
import { arr, local, method, str } from "../../../../src/contracts/index.ts";
import { defineFacet } from "../../../../src/host/index.ts";
import { Authenticators, Http, type HttpContribution } from "../../../../src/node/http/index.ts";
import { context, contributing, send, served, type TestPrincipal } from "../support.ts";
import { LOOPBACK, loopback, whoami } from "./http-test-support.ts";

describe("startup", () => {
	it("fetch answers 503 before load at once, then serves; the registries are resolved once", async () => {
		const server = await served({ "@app/who": whoami }, { load: false });
		const registry = vi.spyOn(server.host, "registry");
		expect((await server.http.fetch(loopback("/whoami"), LOOPBACK)).status).toBe(503);
		await server.load();
		expect(await (await server.http.fetch(loopback("/whoami"), LOOPBACK)).text()).toBe("null");
		const calls = registry.mock.calls.length;
		for (let i = 0; i < 3; i++) await server.http.fetch(loopback("/whoami"), LOOPBACK);
		expect(registry.mock.calls.length).toBe(calls);
		await server.close();
	});

	it("listens once published where its listen setting says; without it no listener", async () => {
		const server = await served({ "@app/who": whoami });
		expect(server.port).toBeGreaterThan(0);
		expect((await send(server.port, "GET", "/whoami")).status).toBe(200);
		await server.close();
		const mounted = await served({ "@app/who": whoami }, { config: { listen: undefined } });
		const listening = mounted.http.listening(context).then(
			() => "listening",
			() => "closed",
		);
		expect((await mounted.http.fetch(loopback("/whoami"), LOOPBACK)).status).toBe(200);
		await mounted.close();
		expect(await listening).toBe("closed");
	});
});

describe("Host and principals", () => {
	it("refuses a Host neither loopback nor contributed (403, with the default headers); admits a contributed one", async () => {
		const server = await served({ "@app/who": whoami, "@app/hosts": contributing({ hosts: ["Notes.Example.com"] }) });
		const refused = await send(server.port, "GET", "/whoami", { headers: { host: "evil.com" } });
		expect([refused.status, refused.headers["x-content-type-options"], refused.headers["cache-control"]]).toEqual([
			403,
			"nosniff",
			"no-store",
		]);
		const through = await send(server.port, "GET", "/whoami", { headers: { host: "notes.example.com" } });
		expect(through.status).toBe(200);
		await server.close();
	});

	it("admits hosts a writable contribution adds and removes at runtime", async () => {
		const Tunnel = local("app.tunnel", { version: 1, params: {}, members: { name: method(arr(str())) } });
		const tunnel = defineFacet<TestPrincipal>((host) =>
			host.serve(Tunnel, (_, self) => {
				const contribution = self.writable<HttpContribution>({ hosts: [] });
				self.contribute(Http, contribution);
				return {
					name: async (hosts) => {
						contribution.set({ hosts });
						return null;
					},
				};
			}),
		);
		const server = await served({ "@app/tunnel": tunnel, "@app/who": whoami });
		const status = async () =>
			(await send(server.port, "GET", "/whoami", { headers: { host: "t.example.com" } })).status;
		expect(await status()).toBe(403);
		const handle = await server.host.get(Tunnel, {}, context);
		await handle.name(["t.example.com"], context);
		expect(await status()).toBe(200);
		await handle.name([], context);
		expect(await status()).toBe(403);
		await server.close();
	});

	it("runs a request without a principal anonymous; asks the authenticators in order, skipping a throwing one", async () => {
		const server = await served({
			"@app/who": whoami,
			"@app/a-broken": defineFacet<TestPrincipal>((_host, self) =>
				self.contribute(Authenticators, () => {
					throw new Error("broken");
				}),
			),
		});
		expect((await send(server.port, "GET", "/whoami")).body.toString()).toBe("null");
		const owner = await send(server.port, "GET", "/whoami", { headers: { "x-principal": "owner" } });
		expect(owner.body.toString()).toBe('{"kind":"owner"}');
		expect(server.errors).toMatchObject([
			{ kind: "hook_failed", hook: "authenticate", plugin: "@app/a-broken" },
			{ kind: "hook_failed", hook: "authenticate", plugin: "@app/a-broken" },
		]);
		await server.close();
	});

	// Opus's security audit H1: a cross-site form posted with the owner's credentials.
	it("never authenticates a foreign request; refuses a foreign Origin and an unsafe browser request without one", async () => {
		let deleted = 0;
		const server = await served({
			"@app/notes": contributing({
				routes: {
					"POST /delete": {
						public: true,
						handler: async (_request, ctx) => {
							if (ctx.principal?.kind === "owner") deleted++;
							return { kind: "json", value: deleted };
						},
					},
					"GET /whoami": {
						public: true,
						handler: async (_request, ctx) => ({ kind: "json", value: ctx.principal ?? null }),
					},
				},
			}),
		});
		const owner = { "x-principal": "owner" };
		const own = `http://127.0.0.1:${server.port}`;
		const crossSite = { ...owner, "sec-fetch-site": "cross-site" };
		expect(
			(await send(server.port, "POST", "/delete", { headers: { ...crossSite, origin: "https://evil.example" } }))
				.status,
		).toBe(403);
		expect(
			(await send(server.port, "POST", "/delete", { headers: { ...owner, "sec-fetch-site": "same-origin" } }))
				.status,
		).toBe(403);
		expect((await send(server.port, "GET", "/whoami", { headers: crossSite })).body.toString()).toBe("null");
		const same = await send(server.port, "POST", "/delete", {
			headers: { ...owner, origin: own, "sec-fetch-site": "same-origin" },
		});
		expect([same.status, same.body.toString()]).toEqual([200, "1"]);
		// Without Fetch Metadata (a script, the TUI): not a browser's request.
		expect((await send(server.port, "POST", "/delete", { headers: owner })).body.toString()).toBe("2");
		await server.close();
	});

	it("authenticates a top-level navigation to a page from another site; a cross-site route runs anonymous", async () => {
		const seen: unknown[] = [];
		const server = await served({
			"@app/pages": contributing({
				routes: {
					"GET /app": {
						public: true,
						page: true,
						handler: async (_request, ctx) => {
							seen.push(ctx.principal ?? null);
							return { kind: "html", body: "app" };
						},
					},
					"POST /hook": {
						public: true,
						crossSite: true,
						handler: async (_request, ctx) => {
							seen.push(ctx.principal ?? null);
							return { kind: "json", value: 1 };
						},
					},
				},
			}),
		});
		const navigate = {
			"x-principal": "owner",
			"sec-fetch-site": "cross-site",
			"sec-fetch-mode": "navigate",
			"sec-fetch-dest": "document",
		};
		await send(server.port, "GET", "/app", { headers: navigate });
		await send(server.port, "GET", "/app", { headers: { ...navigate, "sec-fetch-dest": "iframe" } });
		const hook = await send(server.port, "POST", "/hook", {
			headers: { "x-principal": "owner", origin: "https://github.com", "sec-fetch-site": "cross-site" },
		});
		expect([hook.status, seen]).toEqual([200, [{ kind: "owner" }, null, null]]);
		await server.close();
	});
});

describe("deny by default (slice 13 §2)", () => {
	it("answers 401 to a request nobody authenticates before a route not marked public runs; serves a public one", async () => {
		let ran = 0;
		const server = await served({
			"@app/notes": contributing({
				routes: {
					"GET /private": async () => {
						ran++;
						return { kind: "json", value: "private" };
					},
					"GET /public": { public: true, handler: async () => ({ kind: "json", value: "public" }) },
					"POST /hook": { public: true, crossSite: true, handler: async () => ({ kind: "json", value: "hook" }) },
				},
			}),
		});
		const nobody = await send(server.port, "GET", "/private");
		expect(nobody.status).toBe(401);
		expect(nobody.headers["cache-control"]).toBe("no-store");
		expect(ran).toBe(0);
		expect((await send(server.port, "GET", "/private", { headers: { "x-principal": "owner" } })).status).toBe(200);
		expect((await send(server.port, "GET", "/public")).body.toString()).toBe('"public"');
		// A cross-site route always runs anonymous: public by being one.
		const hook = await send(server.port, "POST", "/hook", {
			headers: { "sec-fetch-site": "cross-site", origin: "https://ci.example.com" },
		});
		expect(hook.body.toString()).toBe('"hook"');
		await server.close();
	});
});

describe("default headers", () => {
	it("narrows script-src to contributed script paths of the origin (slice 11 fix round 1, Opus L8)", async () => {
		const server = await served({
			"@app/page": contributing({
				routes: { "GET /page": { public: true, handler: async () => ({ kind: "html", body: "<p>x</p>" }) } },
				scripts: ["/_chord/web/"],
			}),
		});
		const page = await send(server.port, "GET", "/page");
		expect(String(page.headers["content-security-policy"])).toMatch(
			new RegExp(`script-src http://127\\.0\\.0\\.1:${server.port}/_chord/web/ 'nonce-[^']+';`),
		);
		await server.close();
	});

	it("sends the baseline on every answer, a CSP with the response's own nonce and the contributed framers and sources", async () => {
		let nonce = "";
		const server = await served({
			"@app/page": contributing({
				routes: {
					"GET /page": {
						public: true,
						handler: async (request) => {
							nonce = request.nonce;
							return { kind: "html", body: `<script nonce="${request.nonce}"></script>` };
						},
					},
				},
				framers: ["https://shell.example.com"],
				csp: { "img-src": ["https://cdn.example.com"] },
			}),
		});
		const page = await send(server.port, "GET", "/page");
		expect(page.headers).toMatchObject({
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
		});
		expect(page.headers["x-frame-options"]).toBeUndefined();
		expect(page.headers["content-security-policy"]).toBe(
			`default-src 'none'; script-src 'self' 'nonce-${nonce}'; connect-src 'self' ws://127.0.0.1:${server.port}; base-uri 'none'; form-action 'self'; frame-ancestors https://shell.example.com; img-src https://cdn.example.com`,
		);
		// Fable's recheck: a nonce read from one page must not run a script injected into another.
		const first = nonce;
		await send(server.port, "GET", "/page");
		expect(nonce).not.toBe(first);
		const missing = await send(server.port, "GET", "/nope");
		expect([missing.status, missing.headers["x-content-type-options"]]).toEqual([404, "nosniff"]);
		expect(missing.headers["content-security-policy"]).toMatch(/'nonce-[A-Za-z0-9+/]{22}=='/);
		expect(missing.headers["content-security-policy"]).not.toContain(nonce);
		await server.close();
		const plain = await served({});
		expect((await send(plain.port, "GET", "/")).headers["x-frame-options"]).toBe("DENY");
		await plain.close();
	});

	it("lets a relay's verified request through with its framer", async () => {
		const server = await served({
			"@app/who": whoami,
			"@app/relay": contributing({
				relays: [
					{
						name: "radius",
						verify: (request) =>
							request.headers.get("x-relay") === "secret"
								? { origin: "https://me.relay.example", framer: "https://relay.example" }
								: undefined,
					},
				],
			}),
		});
		const forwarded = { "x-forwarded-for": "203.0.113.9" };
		expect((await send(server.port, "GET", "/whoami", { headers: forwarded })).status).toBe(403);
		const relayed = await send(server.port, "GET", "/whoami", { headers: { ...forwarded, "x-relay": "secret" } });
		expect(relayed.status).toBe(200);
		expect(relayed.headers["content-security-policy"]).toContain("frame-ancestors https://relay.example");
		await server.close();
	});
});
