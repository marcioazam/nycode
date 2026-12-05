// The workers component (slice 10 §3, §4; decision "Slice 10's points"): a forked worker process per address of one
// host kind, started on demand by the route it owns, stopped when idle, never restarted by itself (R2): a crash, a
// `fatal` or a failed start leaves the address failed until `retry` or a rollout. A running worker's lost link is a
// stop its holders start a new worker after, once a minute (decision "A lost worker link is recovered from"). A stop
// asked while a start runs is that start's: the link the route refuses for the suspension, or a child that dies before
// it returned one, ends as the stop, never as a failure.
// Per address, a child's events are recorded on that child as they happen; starts and stops run one after another.
// A worker's exit is published only after its link's work ended (decision "A worker's exit is published after its
// link's work ended"): no call of an exited worker runs, and no change it made lands, once `state` says it is gone.
// Every worker is forked from the kind's worker base, bundled once by `build` (the kit: right after the server
// listens; a start waits for it, and fails when it did not build; decision "Workers start from the base code the server
// booted with").

import type { Context } from "../../context/index.ts";
import type { Address, HostKind, KindShape } from "../../contracts/index.ts";
import type { Params } from "../../contracts/internal.ts";
import type { Principal } from "../../data/index.ts";
import type { Host, RouteHandle, RouteOptions } from "../../host/index.ts";
import type { JsonValue } from "../../json.ts";
import type { BatchError } from "../../state/internal.ts";
import type { Store } from "../../store/store.ts";
import type { Watchable } from "../../watch.ts";
import type { Plugins, RolloutStep } from "../plugins/plugins.ts";
import type { BaseInputs } from "../plugins/scripts/base-inputs.ts";
import { WorkersComponent } from "./component/component.ts";
import type { Resolved } from "./component/records.ts";
import type { CrossedError } from "./coordination/control.ts";

/** What `createWorkers` takes. `kind`, `entry`, `execArgv` and `env` are bootstrap; the functions are called per use. */
export type WorkersOptions<P extends Principal, K extends KindShape> = {
	/** The facet kind its workers load (`"worker"`), shipped by the plugins component. */
	readonly kind: string;
	/**
	 * The worker's entry module (it calls `workerMain`), bundled with the base code it imports by `build`; its Node flags
	 * (their `--conditions` resolve the bundle's imports too) and its environment.
	 */
	readonly entry: string;
	readonly execArgv?: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
	/**
	 * The private directory the worker base's files are written into at the first fork, its own while the component is
	 * open (emptied first, removed at `close`; never touched after it, so a later start may own it then): one that stays
	 * the same between starts lets Node's compile cache know them; none: a new temporary directory.
	 */
	readonly baseDir?: string;
	/**
	 * Node's compile cache for the workers (`NODE_COMPILE_CACHE` in their environment unless `env` sets it): forks load
	 * the base and the packages it imports from compiled code; none: the server's environment decides.
	 */
	readonly compileCache?: string;
	/** The route's `authorize`: whether `principal` may reach `address` (synchronous). */
	readonly authorize: (principal: P, address: Address<K>) => boolean;
	/**
	 * The route's admission (`RouteOptions.admit`, slice 14 §2.3), passed through: no worker starts for a principal the
	 * decision does not allow. It reads only contracts the app's API owns (base code never reloads).
	 */
	readonly admit?: RouteOptions<P, K>["admit"];
	/** Who the worker at `address` is (stamped on its link). */
	readonly principal: (address: Address<K>) => P;
	/** The worker's start data (JSON), before each start; abortable (`close`), a throw fails the start. */
	readonly start: (address: Address<K>, context: Context) => Promise<JsonValue> | JsonValue;
	/** The lock one live worker of `address` holds (across processes). */
	readonly lock: (address: Address<K>) => string;
	/** How long a worker idles before it is stopped: 5 minutes by default. */
	readonly idleMs?: () => number;
	/**
	 * The server host's store, the one its `createHost` got: a worker's exit is published once the commits queued in it
	 * before the exit settled. Required, so it is not forgotten: `undefined` only for a host without a store (nothing
	 * is waited for then).
	 */
	readonly store: Store | undefined;
	readonly plugins: Plugins;
	/** A worker's output; without it, mirrored to this process's own. */
	readonly onOutput?: (address: Address<K>, stream: "stdout" | "stderr", chunk: Uint8Array) => void;
	readonly onError: (error: WorkersError) => void;
};

/**
 * One address's worker (R5): running or on its way, or failed (until `retry` or a rollout) with a public error: a fixed
 * message (`worker failed to start`, `worker exited (SIGSEGV)`) or the child's redacted `fatal`. `incarnation` is this
 * run of the worker's host, the `ctx.incarnation` of every call it makes: there from its link's handshake on, so
 * before its first call is handled (also one its startup makes, long before `running`); absent before.
 */
export type WorkerState =
	| {
			readonly status: "starting" | "running" | "stopping";
			readonly pid: number;
			readonly startedAt: number;
			readonly incarnation?: string;
	  }
	| { readonly status: "failed"; readonly error: CrossedError; readonly at: number };

/** What the component reports (and the state's watch listeners that threw). */
export type WorkersError =
	| {
			readonly kind: "worker_failed";
			readonly address: string;
			/** The full error (a start's throw, a crash, the child's `fatal`): for the app's logs, never public. */
			readonly error: unknown;
			readonly stderrTail?: string;
	  }
	| {
			/** The app's `authorize` threw: the hold is refused (`forbidden`), the error stays private. */
			readonly kind: "authorize_failed";
			readonly address: string;
			readonly error: unknown;
	  }
	| {
			readonly kind: "worker_exited";
			readonly address: string;
			readonly code: number | null;
			readonly signal: string | null;
	  }
	| {
			/** A running worker's link was lost (the heartbeat, a protocol error): it was stopped, its holders start anew. */
			readonly kind: "worker_link_lost";
			readonly address: string;
			readonly error: unknown;
	  }
	| BatchError;

/** How a worker base's build ended: built (the files it read), or failed (esbuild's failure). */
export type WorkersBuilt =
	| { readonly kind: "built"; readonly inputs: BaseInputs }
	| { readonly kind: "failed"; readonly error: unknown };

/** The workers component. */
export interface Workers<K extends KindShape> {
	/**
	 * Per address key its `WorkerState`; no entry when stopped or never started. A JSON watchable. A worker's entry
	 * goes (or turns `failed`) only after its link's work ended: its link is closed first, which aborts the calls it
	 * made (a transaction under a call's `ctx` not yet at its commit is refused) and drops what it sent and was not
	 * handled yet, and the commits those calls had queued in `store` settled. So nothing an exited worker reported is
	 * handled or lands after its exit shows here, and its successor starts after that: an app needs no check of its own
	 * against reports of a worker that is gone.
	 */
	readonly state: Watchable<Readonly<Record<string, WorkerState>>>;
	/**
	 * Bundles the worker base, once (a start waits for it, and starts it when nothing did). Never rejects: how it ended
	 * (`built`: the files it was built from with their bytes' hashes, the app's base code for its workers). Every start
	 * fails while it failed.
	 */
	build(): Promise<WorkersBuilt>;
	/** How the build ended, once it did. */
	readonly built: WorkersBuilt | undefined;
	/**
	 * Suspends `address` while it has holders (`RouteHandle.suspend`), then stops its worker: one a start under way forks
	 * too (the route refuses the link it returns while the address is still suspended), as a stop, never a failure. A
	 * suspension lifted before that start's link for a holder (a `retry`, the last holder's release followed by a new
	 * hold) drops the stop (D120); the last release alone keeps it (D131).
	 */
	stop(address: Address<K>, context: Context): Promise<void>;
	/**
	 * Clears `address`'s failure and suspension: it starts again now if held (`RouteHandle.retry`). During a start whose
	 * stop it lifts, that start's link serves the holders (the stop queued behind it is dropped), and a child of it that
	 * dies before its link is followed by a new start (D120).
	 */
	retry(address: Address<K>, context: Context): Promise<void>;
	/** A rollout step shipping the kind's current set to every worker, one result per worker (§4). */
	step(name: string): RolloutStep;
	/**
	 * Cancels starts, stops every worker, then removes the worker base's files once every worker exited (also when
	 * `context` ends the wait first); new starts reject `released/closed`.
	 */
	close(context: Context): Promise<void>;
}

/**
 * Creates the workers component on `host`: it routes `Kind` itself (`host.route`, before `load`). Its worker base is
 * not built yet (`build`).
 */
export function createWorkers<P extends Principal, N extends string, Q extends Params>(
	host: Host<P>,
	Kind: HostKind<N, Q>,
	options: WorkersOptions<P, HostKind<N, Q>>,
	context: Context,
): Workers<HostKind<N, Q>> {
	// Its addresses are `Address<HostKind<N, Q>>`, as the route hands them over.
	const component = new WorkersComponent(options as unknown as WorkersOptions<Principal, HostKind>, context);
	const route = host.route(
		Kind,
		{
			authorize: (principal, address) => {
				// A throw would reach the holder as the hold's failure: the app's error stays private.
				try {
					return options.authorize(principal, address);
				} catch (error) {
					options.onError({ kind: "authorize_failed", address: address.key, error });
					return false;
				}
			},
			// The address is the route's, of `Kind` (the component works on any kind's); the principal is
			// `options.principal`'s, a `P`.
			// The component's own promise (or its synchronous throw), unwrapped: its recovery relies on the route awaiting
			// exactly it (`#recoverAfter`).
			resolve: (address, routing) =>
				component.resolve(address as unknown as Address<HostKind>, routing) as Promise<Resolved<P>>,
			...(options.admit === undefined ? {} : { admit: options.admit }),
		},
		context,
	);
	component.route = route as unknown as RouteHandle<HostKind>;
	return component as unknown as Workers<HostKind<N, Q>>;
}
