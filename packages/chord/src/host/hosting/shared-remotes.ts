// The remote objects a host's references share (decision "References share one wire hold"): one hold per sharing key
// on each path, joined by every reference with the same key.

import type { Context } from "../../context/index.ts";
import type { Contract } from "../../contracts/index.ts";
import { joinKey } from "../../contracts/internal.ts";
import { canonicalJson, principalJson } from "../../data/internal.ts";
import type { JsonValue } from "../../json.ts";
import type { WireAddress } from "../../link/internal.ts";
import { type Path, RemoteObject } from "../../remote/internal.ts";
import { untraced } from "../../telemetry.ts";
import type { Caller } from "../call-context/ctx.ts";
import type { AnyHost } from "../host.ts";
import type { CheckedParams } from "../reference/reference/target.ts";
import type { Binding } from "../reference/reference.ts";

/** The remote objects references of a host share, per path, by sharing key; each entry owned by its object. */
export class SharedRemotes {
	/** A dropped route path takes its table. */
	readonly #tables = new WeakMap<Path, Map<string, RemoteObject>>();

	/**
	 * Binds `binding` to a remote object over `path`: the one `host` holds for its sharing key, joined with no message
	 * (on a path whose route failed to resolve here, a join is a new request: `path.requested`), or a new one, stored
	 * and bound before it attaches (a resolver re-entering `bind` finds it, and a reference it makes and releases there
	 * is not its last). A `self.get` reference (its hold carries its dependent's chain, Q5), one on a suspended path, and
	 * one whose key's object a provider or relay left failed `waiting` (a new hold is a new request there: a relay's
	 * failed route resolves again for it) hold on their own, as before.
	 */
	bind(
		host: AnyHost,
		binding: Binding,
		Type: Contract,
		params: CheckedParams,
		path: Path,
		address: WireAddress,
		context: Context,
	): RemoteObject {
		const { caller, dependent } = binding;
		const shared = dependent === undefined && !path.suspended;
		const key = shared ? sharingKey(Type, params, address, caller, context) : undefined;
		const found = key === undefined ? undefined : this.#tables.get(path)?.get(key);
		const waiting = found?.state.kind === "failed" && found.state.cause.kind === "waiting";
		if (found !== undefined && !(waiting && path.link !== undefined)) {
			binding.bind(found);
			if (waiting) path.requested(found);
			// A joining getter links to the hold while it is open (decision "Shared work").
			const span = found.span;
			if (span !== undefined && !untraced(context.telemetry)) context.telemetry.addLink({ context: span });
			return found;
		}
		// Owned entries: only the object an entry maps to takes it out, so an ended object never removes a newer one.
		const table = key !== undefined && found === undefined ? this.#tableOf(path) : undefined;
		const unindex =
			table === undefined || key === undefined
				? undefined
				: () => {
						if (table.get(key) === remote) table.delete(key);
					};
		const remote = new RemoteObject(host, Type, params, address, caller, path, dependent, context.telemetry, unindex);
		if (table !== undefined && key !== undefined) table.set(key, remote);
		binding.bind(remote);
		path.attach(remote);
		return remote;
	}

	/** The sharing table of `path`, made by its first shared object. */
	#tableOf(path: Path): Map<string, RemoteObject> {
		let table = this.#tables.get(path);
		if (table === undefined) {
			table = new Map();
			this.#tables.set(path, table);
		}
		return table;
	}
}

/**
 * The key under which references of a host share a remote object: its type, version and fingerprint, its params'
 * identity key, the address its placement computed (`hostAddress` is not in the fingerprint), and its caller (its
 * principal's JSON as the wire carries it, and the incarnation it acts with); every part escaped (`joinKey`).
 */
function sharingKey(
	Type: Contract,
	params: CheckedParams,
	address: WireAddress,
	caller: Caller,
	context: Context,
): string {
	const { principal, incarnation } = caller;
	// A `hostAddress` returns JSON params (checked where the address is routed or served).
	const placed = joinKey([address.kind, canonicalJson(address.params as JsonValue, context)]);
	return joinKey([
		Type.name,
		String(Type.version),
		Type.fingerprint,
		params.key,
		placed,
		principal === undefined ? "-" : `+${principalJson(principal, context)}`,
		incarnation,
	]);
}
