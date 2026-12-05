// A rollout's shipment of the current set to every worker (the component's rollout step, slice 10 §4): the failures
// recorded before it cleared and recovered, the set shipped to every other worker that does not run it, decided at each
// address's turn.

import type { Context } from "../../../context/index.ts";
import { awaitWithContext } from "../../../context/index.ts";
import type { HostKind } from "../../../contracts/index.ts";
import type { RouteHandle } from "../../../host/index.ts";
import type { Plugins, RolloutHost } from "../../plugins/plugins.ts";
import type { PluginScript } from "../../plugins/runtime.ts";
import { uncrossed, uncrossedReport } from "../coordination/control.ts";
import { runsAll, sameStart } from "../runs.ts";
import type { Child, ChildRuns, Ended, Routed, Starting, Target } from "./records.ts";
import type { WorkersState } from "./state.ts";

/** What a rollout needs of the component: the kind, the plugins, the state, the route, the addresses, the forgetting. */
export type RolloutAccess = {
	readonly kind: string;
	readonly plugins: Plugins;
	readonly state: WorkersState;
	readonly route: RouteHandle<HostKind>;
	readonly addresses: ReadonlyMap<string, Routed>;
	readonly forget: (routed: Routed) => void;
};

/**
 * The rollout step (§4): the set as this rollout applied it, read now (before another rollout changes it); the
 * failures recorded before it cleared and the held ones recovered (`RouteHandle.recover`: a stopped address stays
 * suspended; listed once ready or failed, its start loading this rollout's set), a failure whose start still unwinds
 * once that start settled; the set shipped, in parallel, to every other worker that does not run it, decided at its
 * address's turn, reserved now (listed only when shipped). `context`'s abort ends only this wait: the entries still
 * waiting are listed with its error.
 */
export async function rollout(
	access: RolloutAccess,
	context: Context,
): Promise<{ readonly hosts: readonly RolloutHost[] }> {
	const { kind, plugins } = access;
	const scripts = plugins.current(kind) ?? (await plugins.scripts(kind, context));
	const entries: { readonly host: string; readonly entry: Promise<RolloutHost | undefined> }[] = [];
	const recovered = new Set<Routed>();
	for (const routed of [...access.addresses.values()]) {
		if (routed.failure === undefined) continue;
		recovered.add(routed);
		const host = routed.address.key;
		// A failure with a start in flight is that start's (a failed address starts nothing else: a new hold's resolve
		// throws at once, D176): it still unwinds, and the route ignores a recovery until it settled the rejection.
		const failing = routed.starting;
		const entry =
			failing === undefined ? recover(access, routed, scripts) : recoverAfter(access, routed, failing, scripts);
		if (entry !== undefined) entries.push({ host, entry });
	}
	for (const routed of access.addresses.values()) {
		if (recovered.has(routed)) continue;
		const target = targetOf(routed);
		if (target === undefined) continue;
		entries.push({ host: routed.address.key, entry: turn(routed, target, scripts) });
	}
	const hosts = await Promise.all(entries.map(({ host, entry }) => bounded(host, entry, context)));
	return { hosts: hosts.filter((host) => host !== undefined) };
}

/**
 * Clears `routed`'s failure and recovers it: the start the route resolves in this call loads `scripts` (D150), and
 * its entry is that start's load; nothing when nobody holds it (the address goes).
 */
function recover(
	access: RolloutAccess,
	routed: Routed,
	scripts: readonly PluginScript[],
): Promise<RolloutHost> | undefined {
	routed.failure = undefined;
	access.state.refresh();
	routed.recovering = scripts;
	access.route.recover(routed.address);
	routed.recovering = undefined;
	const starting = routed.starting;
	if (starting !== undefined) return retried(routed, starting.started);
	access.forget(routed);
	return undefined;
}

/**
 * `recover` once `failing`, the start whose failure `routed` records, settled; a turn of its own when another
 * rollout recovered it meanwhile. The callbacks are registered on `started` after the route's own wait for it (its
 * resolve's `await` of the very promise `resolve` returned: `createWorkers` passes it through unwrapped): the route
 * settles the rejection in that reaction, with no await before it, so they run once its `recover` resolves again (a
 * test pins it).
 */
function recoverAfter(
	access: RolloutAccess,
	routed: Routed,
	failing: Starting,
	scripts: readonly PluginScript[],
): Promise<RolloutHost | undefined> {
	const settled = (): Promise<RolloutHost | undefined> | undefined => {
		if (routed.failure !== undefined) return recover(access, routed, scripts);
		const target = targetOf(routed);
		return target === undefined ? undefined : turn(routed, target, scripts);
	};
	return failing.started.then(settled, settled);
}

/** A retried address's entry: its start's load report once ready, or its error. */
async function retried(routed: Routed, started: Promise<unknown>): Promise<RolloutHost> {
	const host = routed.address.key;
	try {
		await started;
		const child = routed.child;
		if (child === undefined) throw new Error("worker: exited");
		return { kind: "reloaded", host, report: uncrossedReport(await child.ready.promise) };
	} catch (error) {
		return { kind: "failed", host, error };
	}
}

/** Reserves `routed`'s next turn for `target`, where `decide` ships `scripts` or not. */
function turn(routed: Routed, target: Target, scripts: readonly PluginScript[]): Promise<RolloutHost | undefined> {
	const next = routed.turns.then(() => decide(routed.address.key, target, scripts));
	routed.turns = next.then(
		() => {},
		() => {},
	);
	return next;
}

/**
 * At its turn: nothing when the child runs `scripts` already, else ships them and settles on `reloaded`, its link's
 * loss or its exit. A recovered start is waited for until it started (its child then decides), a child that has
 * not recorded its start's set until `started` (the read may hold an older set), both within the start timer (D151).
 * Decided from what the child runs (`ChildRuns`): from `ready` on what it said, so a set it runs only in part (a
 * plugin that failed at a reload, or at its start) ships again, and a failed build ships every time; before `ready`
 * its start message's set (digests, failed builds), never waiting for `ready` (D144), so an unchanged set ships
 * nothing, a failed build of it too.
 */
async function decide(
	host: string,
	target: Target,
	scripts: readonly PluginScript[],
): Promise<RolloutHost | undefined> {
	let child: Child;
	if (target.kind === "start") {
		try {
			await target.starting.started;
		} catch (error) {
			return { kind: "failed", host, error };
		}
		// A start resolves only after its fork, which set `child`.
		child = target.starting.child as Child;
	} else child = target.child;
	if (child.runs.kind === "reading") {
		try {
			// The start message, sent once its set is recorded, comes before `started`.
			await child.started.promise;
		} catch (error) {
			if (child.ended === undefined) return { kind: "failed", host, error };
		}
	}
	if (child.ended !== undefined) return endedEntry(host, child.ended);
	if (runsSet(child.runs, scripts)) return undefined;
	return ship(host, child, scripts);
}

/** Ships `scripts` to `child`: settles on `reloaded`, `reload_failed`, its link's loss or its exit. */
function ship(host: string, child: Child, scripts: readonly PluginScript[]): Promise<RolloutHost> {
	return new Promise((resolve) => {
		child.reloaded = (reply) => {
			child.reloaded = undefined;
			if (reply.kind === "reloaded") {
				resolve({ kind: "reloaded", host, report: uncrossedReport(reply.report) });
			} else if (child.ended !== undefined) {
				resolve(endedEntry(host, child.ended));
			} else {
				resolve({ kind: "failed", host, error: uncrossed(reply.error) });
			}
		};
		child.process.send({ kind: "reload", scripts });
	});
}

/**
 * What a rollout reserves a turn for at `routed`: its child unless it is stopping; before a fork, only a start a
 * rollout recovered (it loads that rollout's set); any other start before its fork reads the newest set when it forks,
 * which has this rollout's.
 */
export function targetOf(routed: Routed): Target | undefined {
	const { child, starting } = routed;
	if (child !== undefined) return child.status === "stopping" ? undefined : { kind: "child", child };
	return starting?.scripts === undefined ? undefined : { kind: "start", starting };
}

/** The entry of a turn whose child is gone: stopped cleanly, or failed. */
export function endedEntry(host: string, ended: Ended): RolloutHost {
	return ended.kind === "stopped" ? { kind: "stopped", host } : { kind: "failed", host, error: ended.error };
}

/**
 * Whether a child that runs `runs` runs exactly `scripts`; a child still reading its set runs nothing (unreachable from
 * `#decide`, which waits for its `started` first).
 */
export function runsSet(runs: ChildRuns, scripts: readonly PluginScript[]): boolean {
	if (runs.kind === "said") return runsAll(runs.runs, scripts);
	return runs.kind === "starting" && sameStart(runs.start, scripts);
}

/**
 * `entry` (`undefined`: nothing shipped), or `host` listed with the abort's error once `context` aborts first (the entry
 * goes on).
 */
export async function bounded(
	host: string,
	entry: Promise<RolloutHost | undefined>,
	context: Context,
): Promise<RolloutHost | undefined> {
	try {
		return await awaitWithContext(entry, context);
	} catch (error) {
		return { kind: "failed", host, error };
	}
}
