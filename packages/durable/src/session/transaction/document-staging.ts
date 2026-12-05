// Staging of a Transaction's documents: acquiring a draft, creating a fork copy's draft, and retiring.
import { type Draft, track } from "@nycode/chord/delta";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import {
	type AnyDocDefinition,
	type AnyDocToken,
	checkRecordScope,
	checkRecordVersion,
	documentCreate,
	materializeDocumentValue,
	type ResolvedAddress,
	resolveAddress,
} from "../../definitions/documents.ts";
import type { DocumentId, JsonObject } from "../../types.ts";
import { documentKey } from "../keys.ts";
import type { TransactionState } from "./state.ts";
import type { DocumentEntry, DocumentTarget } from "./types.ts";

/** `Tx.doc()`: the draft of the document at the address `args` name, acquired once per address in a transaction. */
export function doc(s: TransactionState, token: AnyDocToken, args: readonly unknown[]): Promise<Draft<JsonObject>> {
	try {
		s.assertOpen();
		const definition = token.definition;
		const resolved = resolveAddress(definition, args);
		assertTaskDocumentsOpen(s, resolved);
		const latest = s.latestDocumentByAddress.get(resolved.id);
		if (latest !== undefined && !latest.retireOnCommit) {
			if (latest.draftPromise !== undefined) return latest.draftPromise;
			if (latest.target?.kind === "fork-copy") {
				latest.draftPromise = s.track(acquireForkCopy(s, latest, definition, latest.target));
				return latest.draftPromise;
			}
		}
		const seed = definition.family === true ? copyJson(args[resolved.nextArgument]) : undefined;
		const docEntry: DocumentEntry = {
			addressId: resolved.id,
			address: resolved.address,
			definition,
			retireOnCommit: false,
		};
		s.documents.push(docEntry);
		s.latestDocumentByAddress.set(docEntry.addressId, docEntry);
		// Capture retirement before awaiting so a pending old acquisition and its replacement stay distinct.
		docEntry.draftPromise = s.track(acquire(s, docEntry, seed, latest?.retireOnCommit === true));
		return docEntry.draftPromise;
	} catch (error) {
		return Promise.reject(error);
	}
}

/** `Tx.retireDoc()`: retire the incarnation at the address `args` name when the transaction commits. */
export function retireDoc(s: TransactionState, token: AnyDocToken, args: readonly unknown[]): Promise<void> {
	try {
		s.assertOpen();
		const definition = token.definition;
		const resolved = resolveAddress(definition, args);
		const latest = s.latestDocumentByAddress.get(resolved.id);
		if (latest?.retireOnCommit) return Promise.resolve();
		if (latest?.target?.kind === "fork-copy") {
			checkRecordScope(definition, latest.target.record);
			latest.retireOnCommit = true;
			return Promise.resolve();
		}
		if (latest?.draftPromise !== undefined) {
			// Retirement of an acquired draft persists its final content before retirement.
			latest.retireOnCommit = true;
			return s.track(latest.draftPromise.then(() => undefined));
		}
		const entry: DocumentEntry = {
			addressId: resolved.id,
			address: resolved.address,
			definition,
			retireOnCommit: true,
		};
		s.documents.push(entry);
		s.latestDocumentByAddress.set(entry.addressId, entry);
		return s.track(findRetirement(s, entry));
	} catch (error) {
		return Promise.reject(error);
	}
}

async function acquire(
	s: TransactionState,
	entry: DocumentEntry,
	seed: JsonValue | undefined,
	skipLoad: boolean,
): Promise<Draft<JsonObject>> {
	const definition = entry.definition!;
	const loaded = skipLoad ? undefined : await s.host.load(definition, entry.addressId, entry.address, s.context);
	s.assertOpen();
	if (loaded !== undefined) {
		checkRecordScope(definition, loaded.record);
		checkRecordVersion(definition, loaded.record, loaded.storedVersion);
		entry.target = { kind: "loaded", document: loaded };
		entry.change = loaded.tracker.beginChange();
		return entry.change.state;
	}
	const scope = entry.address.scope;
	if (scope.kind === "conversation") await s.requireConversation(scope.conversationId);
	if (scope.kind === "task") {
		const task = await s.currentTask(scope.taskId);
		if (task === undefined) throw new Error(`Task ${scope.taskId} does not exist`);
		if (task.state.status === "terminal") throw new Error(`Task ${scope.taskId} is terminal`);
	}
	s.assertOpen();
	const value = copyJson(definition.family === true ? definition.initial(seed) : definition.initial()) as JsonObject;
	const id = await s.host.storage.mintId<DocumentId>();
	s.assertOpen();
	const tracker = track(value);
	entry.target = {
		kind: "created",
		record: documentCreate(definition, entry.address, id),
		version: definition.version,
		tracker,
	};
	entry.change = tracker.beginChange();
	return entry.change.state;
}

async function acquireForkCopy(
	s: TransactionState,
	entry: DocumentEntry,
	definition: AnyDocDefinition,
	target: Extract<DocumentTarget, { readonly kind: "fork-copy" }>,
): Promise<Draft<JsonObject>> {
	const stored = await s.host.storage.document(target.source.id, target.source.at, s.context);
	s.assertOpen();
	if (stored === undefined) {
		throw new Error(`Fork source document ${target.source.id} cannot be read`);
	}
	if (
		stored.record.scope.kind !== "conversation" ||
		stored.record.kind !== target.record.kind ||
		stored.record.key !== target.record.key ||
		stored.record.history !== target.record.history ||
		stored.record.fork !== target.record.fork
	) {
		throw new Error(`Fork source document ${target.source.id} does not match the copied record`);
	}
	const value = materializeDocumentValue(definition, target.record, stored.version, stored.value);
	const tracker = track(value);
	entry.definition = definition;
	entry.target = { kind: "created", record: target.record, version: definition.version, tracker };
	entry.change = tracker.beginChange();
	return entry.change.state;
}

async function findRetirement(s: TransactionState, entry: DocumentEntry): Promise<void> {
	const gate = s.host.touch(documentKey(entry.addressId));
	if (gate !== undefined) await gate;
	const record =
		s.host.cached(entry.addressId)?.record ??
		(await s.host.storage.findDocument(entry.address, "current", s.context));
	s.assertOpen();
	if (record === undefined) return;
	checkRecordScope(entry.definition!, record);
	entry.target = { kind: "retire-only", record };
}

/** The documents of a task whose candidate is terminal are retired at the commit: none may be staged or acquired. */
function assertTaskDocumentsOpen(s: TransactionState, resolved: ResolvedAddress): void {
	const scope = resolved.address.scope;
	if (scope.kind === "task" && s.tasksById.get(scope.taskId)?.write?.record.state.status === "terminal") {
		throw new Error(`Task ${scope.taskId} is terminal`);
	}
}
