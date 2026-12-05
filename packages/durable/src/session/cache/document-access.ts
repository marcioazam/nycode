// How the Session reads documents: loading into its cache, attaching watches and observers, and reading as of an entry.
import type { Context } from "@nycode/chord/context";
import { track } from "@nycode/chord/delta";
import { Watch } from "@nycode/chord/watch";
import {
	type AnyDocToken,
	checkRecordScope,
	checkRecordVersion,
	materializeDocument,
	type ResolvedAddress,
} from "../../definitions/documents.ts";
import type { Observation, Observer } from "../../session-types.ts";
import type { DocumentAddress, Storage } from "../../storage/types.ts";
import type { ConversationId, DocumentId, DocumentRecord, EntryId, JsonObject } from "../../types.ts";
import { documentKey } from "../keys.ts";
import type { MutationLine } from "../line/mutation-line.ts";
import type { ObservedCommit } from "../publication/commit-publisher.ts";
import { closeEndOf, closeEnds, ENDED, guardObserver, observation } from "../publication/observer-guards.ts";
import { NO_OPERATIONS } from "../transaction/held-commits.ts";
import type { LoadedDocument } from "../transaction/types.ts";
import type { DocumentCache } from "./document-cache.ts";
import type { HeldChanges } from "./held-changes.ts";

/** What document access needs of its Session. */
export type DocumentAccessHost = {
	readonly line: MutationLine;
	readonly cache: DocumentCache;
	readonly held: HeldChanges;
	/** The Storage behind the failure guard: `load()` gates its own reads by touching the address first. */
	readonly storage: Storage;
	/** The Storage jobs on the line read through: each read waits while its key has an unpublished writer. */
	readonly gated: Storage;
	/** On the line: wait while `key` has an unpublished writer (`SessionImpl.touch()`). */
	readonly touch: (key: string) => Promise<void> | undefined;
	readonly assertHealthy: () => void;
	readonly followCommits: (listener: (publication: ObservedCommit, context: Context) => void) => () => void;
	readonly subscribeClose: (listener: () => void) => () => void;
	readonly report: (error: unknown) => void;
	readonly failure: () => { readonly error: unknown } | undefined;
};

type Definition = AnyDocToken["definition"];

/** The Session's reads of documents, on its line. */
export class DocumentAccess {
	readonly #host: DocumentAccessHost;

	constructor(host: DocumentAccessHost) {
		this.#host = host;
	}

	/**
	 * Internal, on the line: the current incarnation at `address`, from the cache or loaded from Storage and migrated;
	 * `undefined` when absent.
	 */
	async load(
		definition: Definition,
		addressId: string,
		address: DocumentAddress,
		context: Context,
	): Promise<LoadedDocument | undefined> {
		const { cache, held, storage } = this.#host;
		// What an unpublished commit wrote at the address is in neither the cache nor what Storage shows yet.
		const gate = this.#host.touch(documentKey(addressId));
		if (gate !== undefined) await gate;
		const cached = cache.get(addressId);
		// A tracker serves only tokens of the version its value was materialized for; others reload from Storage.
		if (cached?.valueVersion === definition.version) {
			cache.touch(addressId);
			return cached;
		}
		if (cached !== undefined) {
			// The reload must find what memory holds: held changes are stored before their tracker goes, after a barrier.
			await held.store(() => held.of(cached.record.id), context);
			cache.drop(addressId);
		}
		const record = await storage.findDocument(address, "current", context);
		if (record === undefined) return undefined;
		const stored = await storage.document(record.id, "current", context);
		if (stored === undefined) throw new Error(`Current document ${record.id} (${record.kind}) cannot be read`);
		const value = materializeDocument(definition, stored);
		const loaded: LoadedDocument = {
			addressId,
			record: stored.record,
			storedVersion: stored.version,
			valueVersion: definition.version,
			deltasSinceBase: stored.deltasSinceBase,
			tracker: track(value),
		};
		cache.install(loaded);
		return loaded;
	}

	/** On the line, as one job: the current incarnation at `resolved`, loaded when the cache does not serve it. */
	loadOnLine(
		definition: Definition,
		resolved: ResolvedAddress,
		context: Context,
	): Promise<LoadedDocument | undefined> {
		return this.#host.line.enqueue(async () => {
			this.#host.assertHealthy();
			return { value: await this.load(definition, resolved.id, resolved.address, context) };
		});
	}

	/** `Session.snapshotAsOf()`: the value the conversation document at `address` had as of entry `at`. */
	asOf(
		definition: Definition,
		address: DocumentAddress,
		conversationId: ConversationId,
		at: EntryId,
		context: Context,
	): Promise<JsonObject | undefined> {
		const { gated } = this.#host;
		return this.#host.line.enqueue(async () => {
			this.#host.assertHealthy();
			const storedEntry = await gated.entry(conversationId, at, context);
			if (storedEntry === undefined) {
				throw new Error(`Entry ${at} is not visible from conversation ${conversationId}`);
			}
			const visible: DocumentAddress = {
				...address,
				scope: { kind: "conversation", conversationId: storedEntry.entry.conversationId },
			};
			const record = await gated.findDocument(visible, storedEntry.commitSeq, context);
			if (record === undefined) return { value: undefined };
			const stored = await gated.document(record.id, storedEntry.commitSeq, context);
			if (stored === undefined) {
				throw new Error(`Historical document ${record.id} (${record.kind}) cannot be read`);
			}
			return { value: materializeDocument(definition, stored) };
		});
	}

	/** `Session.watchDoc()` after validation: attach a watch to the document at `resolved`. */
	watch(definition: Definition, resolved: ResolvedAddress, context: Context) {
		const signal = context.abortSignal;
		return this.#attach(
			definition,
			resolved,
			context,
			(loaded) => {
				const watch = this.#observe(definition, loaded, createWatch, endWatch);
				if (signal !== undefined) watch.observeAbort(signal);
				return watch;
			},
			abortWatch,
		);
	}

	/** `Session.observeDoc()` after validation: attach `observer` to the document at `resolved`. */
	observe(
		definition: Definition,
		resolved: ResolvedAddress,
		observer: Observer<Readonly<JsonObject>>,
		context: Context,
	) {
		return this.#attach(
			definition,
			resolved,
			context,
			(loaded) => {
				const guarded = this.#observe(
					definition,
					loaded,
					(_value, detach, report) => guardObserver(observer, detach, report),
					endGuarded,
				);
				return observation(loaded.tracker.value, guarded);
			},
			detachObservation,
		);
	}

	/**
	 * On the line, as one job: load the document at `resolved` and `attach` to it, so the attachment sees every commit
	 * after the value it starts from; `undefined` when absent. Cancelling `context` meanwhile rejects, after `cancel`
	 * undid an attachment made.
	 */
	async #attach<A extends object>(
		definition: Definition,
		resolved: { readonly id: string; readonly address: DocumentAddress },
		context: Context,
		attach: (loaded: LoadedDocument) => A,
		cancel: (attached: A) => void,
	): Promise<A | undefined> {
		const signal = context.abortSignal;
		let cancelled = signal?.aborted ?? false;
		const markCancelled = (): void => {
			cancelled = true;
		};
		signal?.addEventListener("abort", markCancelled, { once: true });
		try {
			const attached = await this.#host.line.enqueue(async () => {
				this.#host.assertHealthy();
				if (cancelled) throw cancellationError(signal);
				const loaded = await this.load(definition, resolved.id, resolved.address, context);
				if (cancelled) throw cancellationError(signal);
				return { value: loaded === undefined ? undefined : attach(loaded) };
			});
			if (attached === undefined) return undefined;
			if (cancelled) {
				cancel(attached);
				throw cancellationError(signal);
			}
			return attached;
		} finally {
			signal?.removeEventListener("abort", markCancelled);
		}
	}

	/**
	 * Follow the address of the incarnation `loaded`, after checking the definition, with the observer `create` makes
	 * from its value, the idempotent detach, and the report of a listener error; returns that observer. It gets each
	 * committed change there, a retirement as a `retired` change with the last value it was given and no ops (a change
	 * in the retiring commit is not published), and a later incarnation as a root replacement. When the commit makes the
	 * owner task of a task document terminal, no later commit can change the address: after its changes the commit
	 * subscription and the pin go, and `ownerEnded` tells the observer, which stays subscribed to the Session's close
	 * until it ends (its detach drops that). `end` gets the Session's close. The current incarnation is pinned in the
	 * cache. The detach runs before `end`; once it ran, nothing more of the commit underway reaches the observer or pins
	 * anything for it. `create` and `ownerEnded` are module functions where they can be, so a watch keeps no closure of
	 * its caller.
	 */
	#observe<O extends Observer<Readonly<JsonObject>>>(
		definition: Definition,
		loaded: LoadedDocument,
		create: (value: Readonly<JsonObject>, detach: () => void, report: (error: unknown) => void) => O,
		ownerEnded: (observer: O) => void,
	): O {
		const host = this.#host;
		checkRecordScope(definition, loaded.record);
		checkRecordVersion(definition, loaded.record, loaded.storedVersion);
		// The closures below keep only the address, as the cache's ID and first record, which the cache shares while the
		// document is cached: `loaded` holds its incarnation's tracker, which a retirement frees.
		const addressId = loaded.addressId;
		const address: DocumentAddress = loaded.record;
		let incarnation: DocumentId | undefined = loaded.record.id;
		// The value of the incarnation followed; none while the address is absent, so the Session keeps no retired value.
		let value: Readonly<JsonObject> | undefined = loaded.tracker.value;
		// The definition version the observer's value has: a change of another version replaces it whole.
		let version = loaded.valueVersion;
		// The incarnation observed stays cached; once it retires or the observer detaches, it is idle again.
		let unpin = host.cache.pin(addressId, incarnation);
		let unsubscribeCommit = (): void => {};
		let unsubscribeClose = (): void => {};
		let attached = true;
		const detach = (): void => {
			if (!attached) return;
			attached = false;
			unsubscribeCommit();
			unsubscribeClose();
			unpin();
		};
		const observer = create(loaded.tracker.value, detach, (error) => host.report(error));
		unsubscribeCommit = host.followCommits((publication, context) => {
			// Listeners run from a copy of the set: another observer's call may have detached this one.
			if (!attached) return;
			let ownerEnds = false;
			for (const change of publication.changes) {
				if (change.type === "task") {
					const scope = address.scope;
					if (
						scope.kind === "task" &&
						change.value.id === scope.taskId &&
						change.value.state.status === "terminal"
					) {
						ownerEnds = true;
					}
					continue;
				}
				// The incarnation followed is at the address by definition; only another record needs the address compared.
				if (change.type !== "document") continue;
				if (change.record.id !== incarnation && !atAddress(change.record, address)) continue;
				if (change.kind === "retire") {
					if (change.record.id !== incarnation) continue;
					// Set with every incarnation.
					const last = value!;
					incarnation = undefined;
					value = undefined;
					unpin();
					observer.advance({ kind: "value", value: last, ops: NO_OPERATIONS, retired: true }, context);
				} else if (change.record.id !== incarnation || change.version !== version) {
					// A new incarnation at the address, or a value of another definition version, whose shape the observer's
					// value does not have: shown whole.
					if (change.record.id !== incarnation) {
						incarnation = change.record.id;
						unpin();
						unpin = host.cache.pin(addressId, incarnation);
					}
					version = change.version;
					value = change.value;
					observer.advance({ kind: "value", value, ops: [["r", value]], retired: false }, context);
				} else {
					// A migration-only base changes nothing for an observer of the new version.
					if (change.ops.length === 0) continue;
					value = change.value;
					observer.advance({ kind: "value", value, ops: change.ops, retired: false }, context);
				}
				// The observer may detach in its call, or throw and be detached: the rest of the commit is not its.
				if (!attached) return;
			}
			if (!ownerEnds) return;
			unsubscribeCommit();
			unpin();
			ownerEnded(observer);
		});
		unsubscribeClose = host.subscribeClose(() => {
			detach();
			observer.end(closeEndOf(observer, closeEnds(host.failure())));
		});
		return observer;
	}
}

/** A document watch over its source's detach and report. */
function createWatch(
	value: Readonly<JsonObject>,
	detach: () => void,
	report: (error: unknown) => void,
): Watch<Readonly<JsonObject>> {
	return new Watch<Readonly<JsonObject>>(value, detach, report);
}

/** Undo a watch attached while its acquisition was aborted. */
function abortWatch(watch: Watch<Readonly<JsonObject>>): void {
	watch.abort();
}

/** Undo an observation attached while its attachment was cancelled. */
function detachObservation(attached: Observation<Readonly<JsonObject>>): void {
	attached.detach();
}

/** A task document's watch delivers the retirement that ends its task, then ends. */
function endWatch(watch: Watch<Readonly<JsonObject>>): void {
	watch.endAfterDelivery();
}

/** A task document's observer ends right after the retirement that ends its task. */
function endGuarded(guarded: Observer<Readonly<JsonObject>>): void {
	guarded.end(ENDED);
}

/** Whether `record` is an incarnation at `address`. */
function atAddress(record: DocumentRecord, address: DocumentAddress): boolean {
	if (record.kind !== address.kind || record.key !== address.key) return false;
	switch (record.scope.kind) {
		case "session":
			return address.scope.kind === "session";
		case "conversation":
			return address.scope.kind === "conversation" && address.scope.conversationId === record.scope.conversationId;
		case "task":
			return address.scope.kind === "task" && address.scope.taskId === record.scope.taskId;
	}
}

/** The error a cancelled attachment rejects with: the signal's reason when it is an error. */
function cancellationError(signal: AbortSignal | undefined): Error {
	return signal?.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted", "AbortError");
}
