// The publication of a stored commit: telemetry events, `observeCommits()` observers, and the Session's own observers.
import type { Context } from "@nycode/chord/context";
import type { WatchEnd } from "@nycode/chord/watch";
import type { SpanAttributes } from "@nycode/telemetry";
import type { CommitObservation, CommitObserver } from "../../session-types.ts";
import type {
	CommitChange,
	CommitPublication,
	DocumentCommitChange,
	Storage,
	StorageWrite,
} from "../../storage/types.ts";
import type { ReportInfo, Seq } from "../../types.ts";
import type { AdoptedDocuments } from "../transaction/types.ts";
import { type GuardedObserver, guardObserver } from "./observer-guards.ts";

/**
 * What the Session's own components observe of one commit (`followCommits()`): a stored commit with its own changes, or
 * a deferred one adopted in memory only (`CommitPersistence`), which changes documents only. Memory is never behind:
 * a later store of held changes is not observed again.
 */
export type ObservedCommit =
	| { readonly kind: "stored"; readonly seq: Seq; readonly changes: readonly CommitChange[] }
	| { readonly kind: "memory"; readonly changes: readonly DocumentCommitChange[] };

/**
 * Queues a commit's host dispatch as one microtask through `then`: in the same queue as `queueMicrotask()`, which Node
 * wraps in an async resource that costs about twice the memory and three times the time per stored commit.
 */
const SETTLED: Promise<void> = Promise.resolve();

/** The default source of a report: a listener, which never fails what ran it. */
export const LISTENER: ReportInfo = { kind: "listener_error" };

/** A telemetry adapter that threw on a commit's event, which must not fail the durable commit. */
const TELEMETRY: ReportInfo = { kind: "host_error", callback: "telemetry" };

/**
 * The observers of one Session's commits, in two kinds: the host's (`observeCommits()`), each behind `guardObserver()`,
 * and the Session's own (`followCommits()`), such as its scheduler's, which keep memory in step with storage, so a throw
 * fails the Session.
 */
export class CommitPublisher {
	readonly #report: (error: unknown, info: ReportInfo, context?: Context) => void;
	/** Host commit observers (`observeCommits()`). */
	readonly #commitListeners = new Set<GuardedObserver<CommitPublication>>();
	/** The Session's own listeners. */
	readonly #internalListeners = new Set<(publication: ObservedCommit, context: Context) => void>();

	constructor(report: (error: unknown, info: ReportInfo, context?: Context) => void) {
		this.#report = report;
	}

	/** Attach a host observer of every stored commit (`Session.observeCommits()`). */
	observeCommits(observer: CommitObserver): CommitObservation {
		const guarded = guardObserver(
			observer,
			() => this.#commitListeners.delete(guarded),
			(error, context) => this.#report(error, LISTENER, context),
		);
		this.#commitListeners.add(guarded);
		return { detach: () => guarded.detach() };
	}

	/** Attach one of the Session's own listeners (`Session.followCommits()`); the result removes it. */
	followCommits(listener: (publication: ObservedCommit, context: Context) => void): () => void {
		this.#internalListeners.add(listener);
		return () => this.#internalListeners.delete(listener);
	}

	/** Whether a host observer is attached: otherwise a publication builds no `CommitPublication`. */
	get hasHostObservers(): boolean {
		return this.#commitListeners.size > 0;
	}

	/**
	 * Call the host observers with `publication` one microtask from now, and, queued before the Session's own observers
	 * run, before the waits they resolve and the aborts they queue. The observers are those attached when it runs; their
	 * guards report a throw.
	 */
	notifyHosts(publication: CommitPublication, context: Context): void {
		void SETTLED.then(() => {
			for (const observer of [...this.#commitListeners]) observer.advance(publication, context);
		});
	}

	/**
	 * Run the Session's own listeners with `publication`, synchronously, each from a copy of the set. A throw does not
	 * skip the others: returns the first one.
	 */
	notifyInternal(publication: ObservedCommit, context: Context): { readonly error: unknown } | undefined {
		let failure: { readonly error: unknown } | undefined;
		for (const listener of [...this.#internalListeners]) {
			// Our own observers are synchronous.
			try {
				listener(publication, context);
			} catch (error) {
				failure ??= { error };
			}
		}
		return failure;
	}

	/**
	 * At publication: publish a stored commit. Its telemetry events first, then the dispatch to `observeCommits()`
	 * observers, queued before the waits and aborts the observers wake, then the Session's own observers. Never throws:
	 * returns the first error of an own observer, which fails the Session once its storage call settled.
	 */
	publish(
		seq: Seq,
		writes: readonly StorageWrite[],
		documents: AdoptedDocuments,
		context: Context,
	): { readonly error: unknown } | undefined {
		const changes: CommitChange[] | undefined =
			this.#commitListeners.size > 0 || this.#internalListeners.size > 0 ? [] : undefined;
		for (const write of writes) {
			switch (write.type) {
				case "entry":
					this.#event(
						"nycode.durable.entry",
						{ "entry.id": write.value.id, "entry.kind": write.value.kind },
						context,
					);
					changes?.push(write);
					break;
				case "submission":
					if (write.value.status === "done" || write.value.status === "unanswered") {
						this.#event(
							"nycode.durable.submission",
							{
								"submission.id": write.value.id,
								status: write.value.status,
								"answer.entry_id": write.value.answer,
							},
							context,
						);
					}
					changes?.push(write);
					break;
				case "conversation":
				case "task":
					changes?.push(write);
			}
		}
		if (changes === undefined) return undefined;
		const tables = changes.length;
		for (const document of documents.observed) changes.push(document);
		const observed: ObservedCommit = { kind: "stored", seq, changes };
		if (this.#commitListeners.size > 0) {
			// One publication for both, unless the commit also stored held changes, which only host listeners get.
			const stored: CommitPublication =
				documents.stored === documents.observed
					? observed
					: { seq, changes: [...changes.slice(0, tables), ...documents.stored] };
			this.notifyHosts(stored, context);
		}
		// The commit is durable: a failing observer neither fails the commit nor skips the others.
		return this.notifyInternal(observed, context);
	}

	/** The Session closes, after the last publication: end the host observers (all synchronous) and drop the own ones. */
	end(observerEnd: WatchEnd): void {
		const observers = [...this.#commitListeners];
		this.#commitListeners.clear();
		for (const observer of observers) observer.end(observerEnd);
		this.#internalListeners.clear();
	}

	/** At publication: record a commit's telemetry event. A throwing adapter is reported, as publication must not throw. */
	#event(name: string, attributes: SpanAttributes, context: Context): void {
		try {
			context.telemetry.addEvent(name, attributes);
		} catch (error) {
			this.#report(error, TELEMETRY, context);
		}
	}
}

/**
 * Run one commit's publication inside the Storage's own scope (`Storage.publishing`), such as a store host's batch;
 * directly without one. `undefined` when it ran at once, else settles once it ran. A Storage that throws instead of
 * running it is reported, and the publication runs directly: the commit is stored, so it must be published.
 */
export function publishInStorageScope(
	publishing: Storage["publishing"],
	publish: () => void,
	context: Context,
	report: (error: unknown) => void,
): Promise<void> | undefined {
	if (publishing === undefined) {
		publish();
		return undefined;
	}
	const done = Promise.withResolvers<void>();
	let ran = false;
	const once = (): void => {
		if (ran) return;
		ran = true;
		try {
			publish();
		} finally {
			done.resolve();
		}
	};
	try {
		publishing(once, context);
	} catch (error) {
		report(error);
		once();
	}
	return done.promise;
}
