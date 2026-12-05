// What the workers component records per address and per child: the bookkeeping types
// and the decided timeouts and public errors.

import type { Address, HostKind } from "../../../contracts/index.ts";
import type { Principal } from "../../../data/index.ts";
import type { PluginScript } from "../../plugins/runtime.ts";
import type { WorkerBase } from "../base.ts";
import type { CrossedError, CrossedReport, Runs } from "../coordination/control.ts";
import type { WorkerProcess } from "../process.ts";
import type { StartSet } from "../runs.ts";

/**
 * A failure an address keeps until `retry` or a rollout: what the public sees (a fixed message, or the child's redacted
 * `fatal`; decision "Slice 10 fix round, worker errors in public") and when.
 */
type Failure = { readonly error: CrossedError; readonly at: number };

/**
 * Why a child fails when it exits, recorded as it happens: a start that failed, a `fatal`, a lost link. `error` is the
 * full error (`onError` only); `public` what holders and `state` get (a fixed one from the exit when absent).
 */
export type Cause = {
	readonly error: unknown;
	readonly public?: CrossedError;
	/** The component ended the child itself (a failed start): its exit is no `worker_exited`. */
	readonly killed?: true;
	/** A running child's link was lost: its address may recover (`#recovers`) instead of failing. */
	readonly lost?: true;
};

/** How a child's reloads end once it is gone: stopped cleanly (a stop's exit) or with an error. */
export type Ended = { readonly kind: "stopped" } | { readonly kind: "failed"; readonly error: unknown };

/** One worker process of an address, with what its events recorded. */
export type Child = {
	readonly process: WorkerProcess;
	status: "starting" | "running" | "stopping";
	/** A stop was asked for: its exit is no crash. */
	stopping: boolean;
	cause: Cause | undefined;
	/** `started`: the app's host listens on its link. */
	readonly started: PromiseWithResolvers<void>;
	/** `ready`: its load report; rejected when it exits before, with its exit's public error. */
	readonly ready: PromiseWithResolvers<CrossedReport>;
	/** Its exit was published (`#left`): its address's next start may go on. */
	readonly gone: PromiseWithResolvers<void>;
	/** Its host's incarnation, from its link's handshake on (`resolve`'s `opened`). */
	incarnation: string | undefined;
	/** Since when it is idle (from `ready`); `undefined` while busy or before `ready`. */
	idleSince: number | undefined;
	/** An idle stop is queued (checked again when it runs). */
	idleStop: boolean;
	/** What it runs, as a rollout's turn decides from it. */
	runs: ChildRuns;
	/** The waiter of its outstanding reload (one at a time: its address's turns). */
	reloaded: ((reply: ReloadReply) => void) | undefined;
	/** Set once its link is gone or it exited: every reload queued behind settles with it. */
	ended: Ended | undefined;
	/** The grace timer of a stop or of a lost link. */
	grace: ReturnType<typeof setTimeout> | undefined;
	/** The lock its start message named; cleared after its exit when it was killed holding it. */
	lock: string | undefined;
};

/**
 * A start queued and not settled, and the stop state the route decides for it (D120, D131): `stopAsked`, set only by a
 * stop whose suspension the route holds, makes its child's end before its link that stop, never a failure (the route
 * agrees: still suspended, the rejection served nobody; lifted, the address resolves again or goes); `refused` that the
 * route did not take its link. `child`: the one it forked, once it did.
 */
export type Starting = {
	readonly started: Promise<Resolved<Principal>>;
	/**
	 * The set it loads when a rollout recovered its address: that rollout's (its retried entry reports this start's
	 * load, D150); otherwise read when it forks, the newest then.
	 */
	readonly scripts: readonly PluginScript[] | undefined;
	stopAsked: boolean;
	refused: boolean;
	child: Child | undefined;
};

/**
 * What a child runs: `reading` from its fork until its start read its set (the read may hold an older set than a
 * rollout's in flight); then `starting`, its start message's set as a decision reads it: each script's digest by plugin
 * and each failed build (by identity), never the builds' sources (D144: a rollout decides a starting worker from it,
 * never waiting for `ready`); from `ready` on `said`, what it last said (`ready`, `reloaded`, `reload_failed`).
 */
export type ChildRuns =
	| { readonly kind: "reading" }
	| { readonly kind: "starting"; readonly start: StartSet }
	| { readonly kind: "said"; readonly runs: Runs };

/** A forked child's runs until its start read its set. */
export const READING: ChildRuns = { kind: "reading" };

/** One address: its operations in a queue, its child, its failure. Kept while it has any of them. */
export type Routed = {
	readonly address: Address<HostKind>;
	queue: Promise<void>;
	/**
	 * Its rollouts' turns, in the order they arrived, whatever its start's phase (one reload outstanding at a time);
	 * settles to nothing (a report kept as its value would stay alive).
	 */
	turns: Promise<void>;
	pending: number;
	child: Child | undefined;
	failure: Failure | undefined;
	starting: Starting | undefined;
	/** Set only while a rollout recovers it (`RouteHandle.recover`): the set the start that recovery queues loads. */
	recovering: readonly PluginScript[] | undefined;
	/** When it last recovered from a lost link (`#recovers`). */
	recovered: number | undefined;
};

/** What a start may take from the app's start hook until `started` (the hook, fork, lock, connect): 60 s. */
export const START_TIMEOUT = 60_000;

/** How long a stopping worker (or one whose link is gone) gets before its tree is killed: 5 s. */
export const GRACE = 5_000;

/** How often idle workers are looked for: every second. */
export const IDLE_CHECK = 1_000;

/** How long a worker idles before it is stopped unless `idleMs` says otherwise: 5 minutes. */
export const IDLE_MS = 5 * 60_000;

/** How long after a recovered lost link another one fails the address: 1 minute. */
export const RECOVERY_WINDOW = 60_000;

/** The public error of a start that failed. */
export const START_FAILED: CrossedError = { message: "worker failed to start", code: "unavailable" };

/** How the worker base's build ended: its handle, or esbuild's failure. */
export type Base =
	| { readonly kind: "built"; readonly base: WorkerBase }
	| { readonly kind: "failed"; readonly error: unknown };

/** What settles a reload's waiter: the worker's answer, or its link's loss (`#ended`, the reason as the error). */
type ReloadReply =
	| { readonly kind: "reloaded"; readonly report: CrossedReport }
	| { readonly kind: "reload_failed"; readonly error: CrossedError };

/** The link type a route's `resolve` returns. */
type Link = WorkerProcess["link"];

/** What the component's `resolve` gives the route: the worker's link, who it is, and where its incarnation goes. */
export type Resolved<P extends Principal> = {
	readonly link: Link;
	readonly principal: P;
	readonly trusted: true;
	readonly opened: (incarnation: string) => void;
	readonly refused: () => void;
};

/** What a rollout's turn decides for: a child that is not stopping, or another rollout's recovered start (D150). */
export type Target =
	| { readonly kind: "child"; readonly child: Child }
	| { readonly kind: "start"; readonly starting: Starting };

/** The public error of a running worker's lost link that fails its address (a second one within the window). */
export const LINK_LOST: CrossedError = { message: "worker lost its link", code: "unavailable" };
