// The workers component itself (`createWorkers`'s): per address a queue of starts and stops,
// the forked child's events recorded as they happen, idle stops, and the close.

import type { Context } from "../../../context/index.ts";
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "../../../context/index.ts";
import type { Address, HostKind } from "../../../contracts/index.ts";
import { ChordError, type Principal } from "../../../data/index.ts";
import type { RouteHandle } from "../../../host/index.ts";
import type { JsonValue } from "../../../json.ts";
import { Batch } from "../../../state/internal.ts";
import type { ChordStore } from "../../../store/store.ts";
import type { Watchable } from "../../../watch.ts";
import type { RolloutStep } from "../../plugins/plugins.ts";
import { buildWorkerBase, type WorkerBase } from "../base.ts";
import { type CrossedError, type FromWorker, uncrossed } from "../coordination/control.ts";
import { clearStaleLock } from "../coordination/lock.ts";
import { type Exit, WorkerProcess } from "../process.ts";
import { startSetOf } from "../runs.ts";
import type { WorkerState, Workers, WorkersBuilt, WorkersOptions } from "../workers.ts";
import {
	type Base,
	type Cause,
	type Child,
	GRACE,
	IDLE_CHECK,
	IDLE_MS,
	LINK_LOST,
	READING,
	RECOVERY_WINDOW,
	type Resolved,
	type Routed,
	START_FAILED,
	START_TIMEOUT,
	type Starting,
} from "./records.ts";
import { rollout } from "./rollout.ts";
import { WorkersState } from "./state.ts";

/** `base` as callers see it. */
function builtOf(base: Base): WorkersBuilt {
	return base.kind === "built" ? { kind: "built", inputs: base.base.inputs } : base;
}

export class WorkersComponent implements Workers<HostKind> {
	/** Set by `createWorkers` once the route exists. */
	route!: RouteHandle<HostKind>;
	readonly state: Watchable<Readonly<Record<string, WorkerState>>>;
	readonly #state: WorkersState;
	readonly #options: WorkersOptions<Principal, HostKind>;
	/** The server host's store, if it has one: `openStore`'s, the one maker of a `Store`. */
	readonly #store: ChordStore | undefined;
	/** What every fork's environment adds to the server's: the app's `env`, the compile cache's directory. */
	readonly #environment: Readonly<Record<string, string>> | undefined;
	/** The worker base's build, started once; its outcome once it ended. */
	#building: Promise<Base> | undefined;
	#base: Base | undefined;
	readonly #addresses = new Map<string, Routed>();
	/** Aborted at `close`: starts waiting in the app's `start` or for `started` end. */
	readonly #closing = new AbortController();
	/** `#closing`'s signal as a context: what a start's waits are bounded by. */
	readonly #closingContext = withAbortSignal(this.#closing.signal, BACKGROUND_CONTEXT);
	/** Whether the route's context closes it already (its first `resolve` attached that). */
	#routing = false;
	#idleTimer: ReturnType<typeof setInterval> | undefined;

	constructor(options: WorkersOptions<Principal, HostKind>, context: Context) {
		this.#options = options;
		this.#store = options.store as ChordStore | undefined;
		const { compileCache, env } = options;
		this.#environment = compileCache === undefined ? env : { NODE_COMPILE_CACHE: compileCache, ...env };
		this.#state = new WorkersState(this.#addresses, new Batch((error) => options.onError(error), undefined));
		// Its value is a `Record<string, WorkerState>`.
		this.state = this.#state as unknown as Watchable<Readonly<Record<string, WorkerState>>>;
		this.#closeWith(context);
	}

	build(): Promise<WorkersBuilt> {
		return this.#built().then(builtOf);
	}

	get built(): WorkersBuilt | undefined {
		return this.#base === undefined ? undefined : builtOf(this.#base);
	}

	/** The worker base's build, started once. */
	#built(): Promise<Base> {
		const { entry, execArgv = [], baseDir } = this.#options;
		this.#building ??= buildWorkerBase(entry, execArgv, baseDir)
			.then(
				// Nothing is written until a fork (`file()`): a build that ends after the close touches no file.
				(base): Base => ({ kind: "built", base }),
				(error: unknown): Base => ({ kind: "failed", error }),
			)
			.then((outcome) => {
				this.#base = outcome;
				return outcome;
			});
		return this.#building;
	}

	/**
	 * The route's `resolve`: a failed address throws its (public) failure synchronously, nothing forks; otherwise a
	 * start, after the previous child's exit.
	 */
	resolve(address: Address<HostKind>, routing: Context): Promise<Resolved<Principal>> {
		if (!this.#routing) {
			this.#routing = true;
			this.#closeWith(routing);
		}
		const routed = this.#routed(address);
		// Thrown, not a rejected promise: the route settles it in this call, so no rejection unwinds for a rollout's
		// recovery to land in (D176).
		if (routed.failure !== undefined) throw uncrossed(routed.failure.error);
		if (this.#closing.signal.aborted) return Promise.reject(closed());
		// The queued start runs after this assignment: it reads its own record.
		const starting: Starting = {
			started: this.#enqueue(routed, () => this.#start(routed, starting, routing)),
			scripts: routed.recovering,
			stopAsked: false,
			refused: false,
			child: undefined,
		};
		routed.starting = starting;
		void starting.started.then(
			() => this.#settled(routed, starting),
			() => this.#settled(routed, starting),
		);
		return starting.started;
	}

	async stop(address: Address<HostKind>, context: Context): Promise<void> {
		const suspended = this.route.suspend(address);
		const routed = this.#addresses.get(address.key);
		if (routed === undefined) return;
		// Only a suspension the route holds marks the start under way (the route then decides its outcome); a stop of an
		// address nobody holds stops, at its turn, whatever child that start leaves (D131).
		const marked = suspended ? routed.starting : undefined;
		if (marked !== undefined) {
			marked.stopAsked = true;
			if (marked.child !== undefined) marked.child.stopping = true;
		}
		await awaitWithContext(
			this.#enqueue(routed, () => (marked === undefined ? this.#stop(routed) : this.#stopMarked(routed, marked))),
			context,
		);
	}

	async retry(address: Address<HostKind>, _context: Context): Promise<void> {
		const routed = this.#addresses.get(address.key);
		if (routed !== undefined) {
			routed.failure = undefined;
			this.#state.refresh();
			this.#forget(routed);
		}
		this.route.retry(address);
	}

	step(name: string): RolloutStep {
		return {
			name,
			kinds: [this.#options.kind],
			reload: (_built, context) =>
				rollout(
					{
						kind: this.#options.kind,
						plugins: this.#options.plugins,
						state: this.#state,
						route: this.route,
						addresses: this.#addresses,
						forget: (routed) => this.#forget(routed),
					},
					context,
				),
		};
	}

	async close(context: Context): Promise<void> {
		if (!this.#closing.signal.aborted) this.#closing.abort(closed());
		clearInterval(this.#idleTimer);
		this.#idleTimer = undefined;
		// Each stop, then what its exit queued (the clear of a killed child's lock file).
		const stops = [...this.#addresses.values()].map((routed) =>
			this.#enqueue(routed, () => this.#stop(routed)).then(() => routed.queue),
		);
		// The base's files stay until every child exited or was killed (a stopping worker's closers may import a lazy
		// chunk), also when `context` ends the wait first: nothing forks once closing, and only files this component
		// wrote go. The kit releases the data directory's lock only after this close resolved.
		const exited = Promise.all(stops).then(() => {
			if (this.#base?.kind === "built") this.#base.base.remove();
		});
		await awaitWithContext(exited, context);
	}

	/** `context`'s abort closes the component (the route's is aborted when the host closes). */
	#closeWith(context: Context): void {
		const signal = context.abortSignal;
		if (signal === undefined || signal.aborted) return;
		signal.addEventListener("abort", () => void this.close(BACKGROUND_CONTEXT).catch(() => {}), { once: true });
	}

	/** The record of `address`, made by its first use. */
	#routed(address: Address<HostKind>): Routed {
		let routed = this.#addresses.get(address.key);
		if (routed === undefined) {
			routed = {
				address,
				queue: Promise.resolve(),
				turns: Promise.resolve(),
				pending: 0,
				child: undefined,
				failure: undefined,
				starting: undefined,
				recovering: undefined,
				recovered: undefined,
			};
			this.#addresses.set(address.key, routed);
		}
		return routed;
	}

	/** Runs `operation` after the address's earlier ones. */
	#enqueue<T>(routed: Routed, operation: () => Promise<T>): Promise<T> {
		routed.pending++;
		const run = routed.queue.then(operation);
		routed.queue = run.then(
			() => this.#done(routed),
			() => this.#done(routed),
		);
		return run;
	}

	/** An operation ended. */
	#done(routed: Routed): void {
		routed.pending--;
		this.#forget(routed);
	}

	/** A start settled: no longer starting. */
	#settled(routed: Routed, starting: Starting): void {
		if (routed.starting === starting) routed.starting = undefined;
	}

	/** Forgets an address with no operation, no child and no failure. */
	#forget(routed: Routed): void {
		if (routed.pending === 0 && routed.child === undefined && routed.failure === undefined) {
			this.#addresses.delete(routed.address.key);
		}
	}

	/**
	 * A start: after the previous child's exit and the worker base's build, the app's start data, the fork, the start
	 * message with its set, then `started`, all within one start timer (decision "One start timer covers the app's
	 * start hook"). Its failure fails the address; `close` ends it at any of its waits (an app's `start` that ignores
	 * its signal too), a forked child is stopped.
	 */
	async #start(routed: Routed, starting: Starting, routing: Context): Promise<Resolved<Principal>> {
		const { address } = routed;
		// After the previous child's exit was published (its link closes before, which may have asked for this start):
		// a crash recorded meanwhile rejects this start.
		await routed.child?.gone.promise;
		const crashed = routed.failure;
		if (crashed !== undefined) throw uncrossed(crashed.error);
		if (this.#closing.signal.aborted) throw closed();
		// The kind's worker base: a start waits for its build, and fails while it failed.
		const base = await awaitWithContext(this.#built(), this.#closingContext).catch(() => {
			// `#built` never rejects: the close ended the wait.
			throw closed();
		});
		if (this.#closing.signal.aborted) throw closed();
		if (base.kind === "failed") throw this.#fail(routed, { error: base.error, public: START_FAILED }, undefined);
		// The start's own work from here, under one signal: the close or the start timer ends whichever wait it is in (the
		// app's start hook, the set's read, the lock's clear, `started`), and the start fails with the timer's error.
		const expired = new AbortController();
		const timer = setTimeout(
			() => expired.abort(new Error(`worker ${address.key}: did not start within ${START_TIMEOUT / 1000} s`)),
			START_TIMEOUT,
		);
		const signal = AbortSignal.any([this.#closing.signal, expired.signal]);
		try {
			const data = await this.#startData(routed, routing, signal);
			// Checked in the same synchronous step as the fork, which writes the base's files (`file()`): never after the
			// close (the kit releases the data directory's lock after it; a later start owns `baseDir` then).
			if (this.#closing.signal.aborted) throw closed();
			let child: Child;
			try {
				child = this.#fork(routed, starting, base.base);
			} catch (error) {
				throw this.#fail(routed, { error, public: START_FAILED }, undefined);
			}
			return await this.#connect(routed, starting, child, data, routing, signal);
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * The app's start data for `routed`'s worker, ended by `signal` (the close, or the start timer, whose error fails the
	 * start).
	 */
	async #startData(routed: Routed, routing: Context, signal: AbortSignal): Promise<JsonValue> {
		try {
			const data = Promise.resolve(this.#options.start(routed.address, withAbortSignal(signal, routing)));
			return await awaitWithContext(data, withAbortSignal(signal, BACKGROUND_CONTEXT));
		} catch (error) {
			if (this.#closing.signal.aborted) throw closed();
			throw this.#fail(routed, { error, public: START_FAILED }, undefined);
		}
	}

	/**
	 * The forked `child`'s start: its set (the recovering rollout's, else the newest), the lock's clear, the start
	 * message, then `started`. Every app hook in here throws privately (`worker_failed`); holders and `state` get the
	 * fixed public message (Astra's recheck R3: `principal` threw through to a guest).
	 */
	async #connect(
		routed: Routed,
		starting: Starting,
		child: Child,
		data: JsonValue,
		routing: Context,
		signal: AbortSignal,
	): Promise<Resolved<Principal>> {
		const { address } = routed;
		const context = withAbortSignal(signal, routing);
		try {
			const scripts = starting.scripts ?? (await this.#options.plugins.scripts(this.#options.kind, context));
			child.runs = { kind: "starting", start: startSetOf(scripts) };
			const lock = this.#options.lock(address);
			// A worker killed without its exit hooks (SIGKILL), maybe by an earlier server, left its socket file, which fails
			// its successors closed. The component is the one clearer of its addresses' locks, in the address's queue: one
			// clear at a time (decision "Stale lock files are cleared by the starter"). A live holder (an old worker still
			// exiting) is kept and waited for.
			await clearStaleLock(lock, context);
			child.lock = lock;
			child.process.send({ kind: "start", address, start: data, scripts, lock });
			await awaitWithContext(child.started.promise, withAbortSignal(signal, BACKGROUND_CONTEXT));
			return {
				link: child.process.link,
				principal: this.#options.principal(address),
				trusted: true,
				opened: (incarnation) => this.#opened(routed, child, incarnation),
				// The route did not take the link: the stop queued behind this start stops its child.
				refused: () => {
					starting.refused = true;
				},
			};
		} catch (error) {
			// Closing is a stop (no failure); anything else fails the start.
			if (this.#closing.signal.aborted) child.stopping = true;
			else child.cause ??= { error, public: START_FAILED, killed: true };
			child.process.kill();
			await child.gone.promise;
			if (this.#closing.signal.aborted) throw closed();
			throw uncrossed(routed.failure?.error ?? START_FAILED);
		}
	}

	/** Forks the address's worker and records its events on it as they happen. */
	#fork(routed: Routed, starting: Starting, base: WorkerBase): Child {
		const { address } = routed;
		const onOutput = this.#options.onOutput;
		let child!: Child;
		const process = new WorkerProcess(
			{
				entry: base.file(),
				// No `--enable-source-maps`: Node would parse the base's whole map at the first stack made text (Chord makes a
				// kept error's stack text at once), a p2 session worker's about 1M positions, 50 MiB of its heap for its
				// life. Stacks name the bundle's files and functions; its source maps lie beside them (an app passes the
				// flag in `execArgv` to have Node map them, at that cost).
				execArgv: this.#options.execArgv ?? [],
				...(this.#environment === undefined ? {} : { env: this.#environment }),
				...(onOutput === undefined ? {} : { onOutput: (stream, chunk) => onOutput(address, stream, chunk) }),
			},
			{
				control: (message) => this.#control(routed, child, message),
				linkLost: () => this.#linkLost(child),
				linkClosed: () => this.#linkClosed(child),
				exited: (exit) => this.#exited(routed, child, exit),
			},
		);
		child = {
			process,
			status: "starting",
			// A stop asked while its start ran (before this fork): the child's end is that stop.
			stopping: starting.stopAsked,
			cause: undefined,
			started: Promise.withResolvers(),
			ready: Promise.withResolvers(),
			gone: Promise.withResolvers(),
			incarnation: undefined,
			idleSince: undefined,
			idleStop: false,
			runs: READING,
			reloaded: undefined,
			ended: undefined,
			grace: undefined,
			lock: undefined,
		};
		// Nobody may wait for them.
		child.started.promise.catch(() => {});
		child.ready.promise.catch(() => {});
		starting.child = child;
		routed.child = child;
		this.#state.refresh();
		this.#watchIdle();
		return child;
	}

	/**
	 * `child`'s link completed its handshake with its host's `incarnation`: in `state` before anything else that host
	 * sent is handled, so a handler of its first call finds its `ctx.incarnation` there.
	 */
	#opened(routed: Routed, child: Child, incarnation: string): void {
		child.incarnation = incarnation;
		if (routed.child === child) this.#state.refresh();
	}

	/** A control message of `child`. */
	#control(routed: Routed, child: Child, message: FromWorker): void {
		switch (message.kind) {
			case "started":
				child.started.resolve();
				return;
			case "ready":
				child.status = "running";
				child.idleSince = message.idle ? Date.now() : undefined;
				child.runs = { kind: "said", runs: message.runs };
				child.ready.resolve(message.report);
				if (routed.child === child) this.#state.refresh();
				return;
			case "idle":
				child.idleSince = message.idle ? (child.idleSince ?? Date.now()) : undefined;
				return;
			case "fatal":
				// Redacted by the child's `redact`: public as it is.
				child.cause ??= { error: uncrossed(message.error), public: message.error };
				child.started.reject(uncrossed(message.error));
				child.process.kill();
				return;
			case "reloaded":
			case "reload_failed":
				child.runs = { kind: "said", runs: message.runs };
				child.reloaded?.(message);
		}
	}

	/** This side closed `child`'s link (the heartbeat, a protocol error): its child is stopped, its exit a lost link. */
	#linkLost(child: Child): void {
		this.#ended(child);
		if (child.stopping) return;
		child.cause ??= lostLink(child);
		this.#shutdown(child);
		this.#state.refresh();
	}

	/**
	 * The child's side closed its link (it is exiting, or it closed its IPC and lives on): its reloads end; one that does
	 * not exit within the grace is killed, its exit a lost link unless a stop was asked by then (read when the grace
	 * ends: a stop asked after the close is that stop too). A stop's own grace stays; a stop asked during its start has
	 * sent no `shutdown` yet and armed none.
	 */
	#linkClosed(child: Child): void {
		this.#ended(child);
		if (child.grace !== undefined) return;
		child.grace = setTimeout(() => {
			if (!child.stopping) child.cause ??= lostLink(child);
			child.process.kill();
		}, GRACE);
	}

	/**
	 * `child` exited, its link closed before this was told (`WorkerProcess`): what it sent and was not handled yet is
	 * dropped and the calls it made are aborted, so a transaction of theirs not yet at its commit is refused. Its
	 * waiters end now; its exit is published (`#left`) once the commits queued in the server's store before now
	 * settled (the only changes of its calls that can still land: a queued commit ignores its caller's abort). Until
	 * then `state` still shows it, and its address's next start waits (`gone`).
	 */
	#exited(routed: Routed, child: Child, exit: Exit): void {
		clearTimeout(child.grace);
		// Read now: what its events recorded up to its exit.
		const clean = child.stopping && child.cause === undefined;
		const cause: Cause = child.cause ?? { error: exitError(routed.address, exit, child) };
		const shown = cause.public ?? publicExit(exit, child);
		const failure = clean ? undefined : { ...cause, public: shown };
		child.started.reject(uncrossed(shown));
		child.ready.reject(uncrossed(shown));
		this.#ended(child);
		const lock = child.lock;
		// A child a signal ended (SIGKILL) ran no exit hooks: its socket file would stay until the address's next start.
		// Cleared in the queue, like a start's clear; a failure here is the next start's to report (it clears again).
		if (lock !== undefined && exit.signal !== null) {
			void this.#enqueue(routed, () => clearStaleLock(lock, BACKGROUND_CONTEXT)).catch(() => {});
		}
		// `settled` never rejects.
		void (this.#store?.settled() ?? Promise.resolve()).then(() => {
			this.#left(routed, child, exit, failure);
			child.gone.resolve();
		});
	}

	/**
	 * Publishes `child`'s exit: a stop's exit (no `failure`) forgets it, as does a lost link the address recovers from
	 * (`worker_link_lost`: its holders' route resolves again, a start after this); any other is a crash that fails the
	 * address (`worker_exited` and `worker_failed` once, the full error and stderr tail for the app's logs only), except
	 * once the component closes.
	 */
	#left(
		routed: Routed,
		child: Child,
		exit: Exit,
		failure: (Cause & { readonly public: CrossedError }) | undefined,
	): void {
		if (routed.child !== child) return;
		routed.child = undefined;
		if (failure !== undefined && !this.#closing.signal.aborted) {
			if (failure.lost === true && this.#recovers(routed)) {
				this.#options.onError({ kind: "worker_link_lost", address: routed.address.key, error: failure.error });
			} else {
				const { code, signal } = exit;
				// A failed start's kill is the component's own act (Opus's second recheck): only `worker_failed`.
				if (failure.killed !== true) {
					this.#options.onError({ kind: "worker_exited", address: routed.address.key, code, signal });
				}
				this.#fail(routed, failure, child.process.stderrTail);
			}
		}
		this.#state.refresh();
		this.#forget(routed);
	}

	/**
	 * Whether `routed` recovers from its running child's lost link, recorded when it does: not within a minute of the
	 * last recovery, so a worker that loses every link fails instead of restarting in a loop.
	 */
	#recovers(routed: Routed): boolean {
		const now = Date.now();
		if (routed.recovered !== undefined && now - routed.recovered < RECOVERY_WINDOW) return false;
		routed.recovered = now;
		return true;
	}

	/**
	 * `child`'s link is gone or it exited (the first of these): its outstanding reload and every one queued behind it
	 * settle, `stopped` when a stop asked for it, else failed.
	 */
	#ended(child: Child): void {
		if (child.ended !== undefined) return;
		child.ended =
			child.stopping && child.cause === undefined
				? { kind: "stopped" }
				: { kind: "failed", error: new ChordError({ code: "unavailable", message: "worker: its link is gone" }) };
		child.reloaded?.({ kind: "reload_failed", error: { message: "worker: its link is gone" } });
	}

	/**
	 * Fails `routed` with `cause` (`worker_failed` once, with the full error and `stderrTail`); returns the public error
	 * a start rejects with.
	 */
	#fail(routed: Routed, cause: Cause & { readonly public: CrossedError }, stderrTail: string | undefined): Error {
		routed.failure = { error: cause.public, at: Date.now() };
		this.#options.onError({
			kind: "worker_failed",
			address: routed.address.key,
			error: cause.error,
			...(stderrTail === undefined ? {} : { stderrTail }),
		});
		this.#state.refresh();
		return uncrossed(cause.public);
	}

	/**
	 * A stop whose suspension marked `starting`, at its turn (after the start settled and the route answered it). A
	 * refused link: the stop. Otherwise the route took the link because the suspension was lifted for a start (a
	 * `retry`, the last holder's release followed by a new hold), or the start ended before its link (nothing is left
	 * to stop): the stop is dropped and the mark cleared, so the child's later end counts as what it is (D120, D131).
	 */
	async #stopMarked(routed: Routed, starting: Starting): Promise<void> {
		if (starting.refused) {
			await this.#stop(routed);
			return;
		}
		// The start settled: only its child still reads the mark.
		if (starting.child !== undefined) starting.child.stopping = false;
	}

	/** A stop: `shutdown`, the grace, then the tree killed; resolves once its exit was published. */
	async #stop(routed: Routed): Promise<void> {
		const child = routed.child;
		if (child === undefined) return;
		child.stopping = true;
		this.#shutdown(child);
		this.#state.refresh();
		await child.gone.promise;
	}

	/** Asks `child` to shut down and kills its tree after the grace. */
	#shutdown(child: Child): void {
		child.status = "stopping";
		child.process.send({ kind: "shutdown" });
		clearTimeout(child.grace);
		child.grace = setTimeout(() => child.process.kill(), GRACE);
	}

	/** Starts the idle check (every second) while any worker exists. */
	#watchIdle(): void {
		if (this.#idleTimer !== undefined) return;
		this.#idleTimer = setInterval(() => this.#checkIdle(), IDLE_CHECK);
		this.#idleTimer.unref();
	}

	/** Queues a stop for every worker idle since `idleMs()`; stops checking once no worker is left. */
	#checkIdle(): void {
		const idleMs = this.#idleMs();
		const now = Date.now();
		let workers = 0;
		for (const routed of this.#addresses.values()) {
			const child = routed.child;
			if (child === undefined) continue;
			workers++;
			if (child.idleStop || child.status !== "running") continue;
			if (child.idleSince === undefined || now - child.idleSince < idleMs) continue;
			child.idleStop = true;
			void this.#enqueue(routed, () => this.#idleStop(routed, child));
		}
		if (workers === 0) {
			clearInterval(this.#idleTimer);
			this.#idleTimer = undefined;
		}
	}

	/** An idle stop when it runs: only if `child` is still the address's and still idle (a hold may have come since). */
	async #idleStop(routed: Routed, child: Child): Promise<void> {
		child.idleStop = false;
		if (routed.child !== child || child.idleSince === undefined) return;
		if (Date.now() - child.idleSince < this.#idleMs()) return;
		await this.#stop(routed);
	}

	/** How long a worker idles before it is stopped. */
	#idleMs(): number {
		return this.#options.idleMs?.() ?? IDLE_MS;
	}
}

/** What new starts reject with once the component closes. */
export function closed(): ChordError {
	return new ChordError({ code: "released", reason: "closed", message: "workers: closed" });
}

/**
 * The cause of `child`'s lost link (the heartbeat, a protocol error, its own close of its link) while it lives: after
 * `ready`, one its address may recover from; before it, a failed start, its public error taken now (a shutdown that
 * follows makes it `stopping`, whose exit would read as the shutdown's own).
 */
function lostLink(child: Child): Cause {
	const error = new Error("worker: link lost");
	return child.status === "running" ? { error, public: LINK_LOST, lost: true } : { error, public: START_FAILED };
}

/** The full error of an exit nobody asked for (the app's logs). */
function exitError(address: Address, { code, signal }: Exit, child: Child): Error {
	const how = signal === null ? `code ${code}` : `signal ${signal}`;
	const when = child.status === "starting" ? "exited before it was ready" : "exited";
	return new ChordError({ code: "unavailable", message: `worker ${address.key}: ${when} (${how})` });
}

/** The public error of an exit: a start that failed, or the exit's code or signal. */
function publicExit({ code, signal }: Exit, child: Child): CrossedError {
	if (child.status === "starting") return START_FAILED;
	return { message: `worker exited (${signal ?? `code ${code}`})`, code: "unavailable" };
}
