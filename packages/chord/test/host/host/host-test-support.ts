// Contracts and facets shared by the Host tests of this directory.

import { int, local, method, str } from "../../../src/contracts/index.ts";
import type { FacetHost } from "../../../src/host/index.ts";
import { constant } from "../../../src/state/index.ts";

export const Info = local("app.info", { version: 1, params: {}, members: { title: str() } });
export const Counter = local("app.counter", { version: 1, params: {}, members: { count: int(), bump: method() } });
export const Page = local("app.page", { version: 1, params: { id: int() }, members: { id: int() } });
export const Svc = local("app.svc", { version: 1, params: { id: int() }, members: { n: int() } });
export const Core = local("app.core", { version: 1, params: {}, members: { n: int() } });

export const noErrors = { onError: () => {} };

/** Serves `Svc`: one native whose open waits for `gate` and whose close records its value and reason in `closes`. */
export function serveGated(h: FacetHost, gate: Promise<void>, closes: string[]): void {
	h.serve(Svc, ({ id }, self) => {
		self.open(
			async () => {
				await gate;
				return `svc ${id}`;
			},
			(value, reason) => void closes.push(`${value} ${reason.kind}`),
		);
		return { n: constant(id) };
	});
}
