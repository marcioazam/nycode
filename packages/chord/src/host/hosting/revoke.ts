// Revocation (§4, R10, R11): what a revocation ends on a host, synchronously: the objects of the principals it revokes,
// the requests not bound, this host's own requests over its paths, and the child links.

import type { Context } from "../../context/index.ts";
import { ChordError, type Principal } from "../../data/index.ts";
import { canonicalJson } from "../../data/internal.ts";
import type { JsonValue } from "../../json.ts";
import type { HostLink, Upstream } from "../../remote/internal.ts";
import type { RevocationKeys } from "../admission/revocation.ts";
import type { ChordObject } from "../object/object.ts";
import type { UnboundIndex } from "../routing/unbound.ts";

/** What a revocation reads and ends of its host. */
export type RevocationSite = {
	readonly objects: ReadonlyMap<string, ChordObject>;
	readonly unbound: UnboundIndex;
	readonly links: ReadonlySet<HostLink>;
	readonly keys: RevocationKeys;
	/** This host's requests over its paths, read after the objects ended. */
	pathHolders(): Upstream[];
	/** Whether `principal` is the host's own: revocation never touches it. */
	isOwn(principal: Principal, context: Context): boolean;
};

/** Revokes `revocation` on `site`; how many objects it ended and child links it closed. */
export function revokeAll(site: RevocationSite, revocation: JsonValue, context: Context): number {
	let count = 0;
	const key = canonicalJson(revocation, context);
	const revoked = (principal: Principal): boolean =>
		!site.isOwn(principal, context) && site.keys.revokes(principal, key, context);
	const error = (label: string): ChordError =>
		new ChordError({ code: "forbidden", reason: "revoked", message: `${label}: revoked` });
	for (const object of [...site.objects.values()]) {
		if (object.principal === undefined || !revoked(object.principal)) continue;
		object.end(error(object.label));
		count++;
	}
	// Requests not bound (waiting for the publication or a provider, refused, waiting for their link) end too: nothing
	// revives them.
	const unbound = error("an unbound request");
	site.unbound.revoke(revoked, unbound);
	for (const link of site.links) link.revokeUnbound(revoked, unbound);
	// This host's own requests over its paths, linked or not (a route still resolving, a link down): a later link
	// would hold them again (fix round 1).
	for (const holder of site.pathHolders()) {
		if (holder.kind !== "remote") continue;
		const { principal } = holder.caller;
		if (principal !== undefined && revoked(principal)) holder.revoke(error(holder.label));
	}
	// Down the route links before the child links close: a worker ends the principal's objects with the revocation's
	// error before the closed origins release their holds.
	for (const link of site.links) if (link.role === "route") link.send({ kind: "revoke", revocation });
	for (const link of [...site.links]) {
		if (link.role !== "child" || !revoked(link.principal)) continue;
		link.close();
		count++;
	}
	return count;
}
