// Tests of the HTTP component (slice 10 §2; decisions "The HTTP core is a fetch handler", "The HTTP server is a native
// object", "The HTTP component's security baseline"): `fetch` waiting for the publication, the registries resolved
// once, the listener opening after the publication (none without `listen`, a later change reported), allowed hosts from
// contributions, authenticators, foreign requests and `Origin`, pages and cross-site routes, the default headers on the
// component's own answers, throwing routes and wraps, a reload swapping a route while a request runs, `close` (also
// while authenticating), a mounted handler, and requests' scopes collected.
//
// Servers, principals and request helpers shared by the HTTP tests of this directory.

import { contributing } from "../support.ts";

/** A route answering who it runs as. */
export const whoami = contributing({
	routes: {
		"GET /whoami": {
			public: true,
			handler: async (_request, ctx) => ({ kind: "json", value: ctx.principal ?? null }),
		},
	},
});

/** A loopback request to `fetch` directly, as a mounted server would make it. */
export function loopback(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Request {
	return new Request(`http://127.0.0.1:8788${path}`, {
		...init,
		headers: { host: "127.0.0.1:8788", ...init.headers },
	});
}

/** Resolves with `value` after `ms`. */
export function sleepThen<T>(ms: number, value: T): Promise<T> {
	return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

/** The connection of `loopback`'s requests. */
export const LOOPBACK = { localAddress: "127.0.0.1", localPort: 8788 };
