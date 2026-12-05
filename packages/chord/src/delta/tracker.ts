// Change tracking over one strict-JSON value: drafts, prepared changes, adoption, and `appendText` for streamed strings.
import type { JsonValue } from "../json.ts";
import { applyImmutableTrusted } from "./apply-immutable-trusted.ts";
import type { Draft } from "./draft.ts";
import type { Op } from "./index.ts";
import { applyImmutable } from "./ops/apply.ts";
import { equalJson } from "./ops/json-equal.ts";
import { ownedSlice } from "./ops/text.ts";
import { cloneNode } from "./overlay/clone.ts";
import { CompetitorRegistry } from "./overlay/competitors.ts";
import { emitOperations } from "./overlay/emit/emit-operations.ts";
import { abortContext, clearContext, createContext, releaseOverlayReferences } from "./overlay/lifecycle.ts";
import { assertReadable, assertWritable, markDirty, nodeBase } from "./overlay/state/node-state.ts";
import { hasObjectWrite, objectHas, objectValue, setObjectWrite } from "./overlay/state/object-entries.ts";
import { NODE, type OverlayContext, type OverlayNode, type StatusCell } from "./overlay/state/overlay-types.ts";

export type { Draft, JsonValue, Op };

/** Keys of `T` whose value type is exactly `string`: required, and not a string literal type. */
export type StringKeys<T> = T extends readonly unknown[]
	? never
	: { [Key in keyof T]: string extends T[Key] ? (T[Key] extends string ? Key : never) : never }[keyof T];

/** A change whose operations and next value are computed; `Tracker.adopt` makes it current. */
export interface Prepared<T extends object> {
	readonly base: T;
	readonly value: T;
	readonly ops: readonly Op[];
	readonly baseRevision: number;
	abort(): void;
}

/** An open draft over the tracked value. */
export interface Change<T extends object> {
	readonly state: Draft<T>;
	prepare(): Prepared<T>;
	abort(): void;
}

/** The current value, its revision, and the entry points that make changes. */
export interface Tracker<T extends object> {
	readonly value: T;
	readonly revision: number;
	beginChange(): Change<T>;
	prepareReplace(value: T): Prepared<T>;
	adopt(prepared: Prepared<T>): void;
}

const PREPARED = new WeakMap<object, OverlayContext>();

class PreparedImpl<T extends object> implements Prepared<T> {
	readonly #context: OverlayContext;
	readonly value: T;
	readonly base: T;
	readonly ops: readonly Op[];

	constructor(context: OverlayContext, value: T, operations: readonly Op[]) {
		this.#context = context;
		this.value = value;
		this.base = context.baseValue as T;
		this.ops = operations;
		PREPARED.set(this, context);
	}

	get baseRevision(): number {
		return this.#context.baseRevision;
	}

	abort(): void {
		abortContext(this.#context);
	}
}

class ChangeImpl<T extends object> implements Change<T> {
	#context: OverlayContext | undefined;
	#preparedStatus: StatusCell | undefined;
	#settled = false;

	constructor(context: OverlayContext) {
		this.#context = context;
	}

	get state(): Draft<T> {
		const state = this.#context?.root?.proxy;
		if (state === undefined) throw new TypeError("Cannot use a settled overlay");
		return state as Draft<T>;
	}

	prepare(): Prepared<T> {
		if (this.#settled) throw new Error("Change has already been settled");
		const context = this.#context!;
		assertWritable(context);
		context.status.value = "prepared";
		try {
			if (!context.replacement) context.ops = context.dirty.length === 0 ? [] : emitOperations(context);
			const prepared = materializePrepared<T>(context);
			this.#preparedStatus = context.status;
			this.#settled = true;
			return prepared;
		} catch (error) {
			context.status.value = "aborted";
			clearContext(context);
			this.#settled = true;
			throw error;
		} finally {
			this.#context = undefined;
		}
	}

	abort(): void {
		if (this.#settled) {
			if (this.#preparedStatus?.value === "prepared") this.#preparedStatus.value = "aborted";
			this.#preparedStatus = undefined;
			return;
		}
		this.#settled = true;
		abortContext(this.#context!);
		this.#context = undefined;
	}
}

/**
 * Tracks one value: the drafts begun over it, and the prepared changes it may adopt. The open and competing drafts live
 * in a `CompetitorRegistry` the tracker owns; contexts reach it through a `WeakRef`, so a retained `Prepared` keeps
 * neither the tracker nor its drafts alive.
 */
class TrackerImpl<T extends object> implements Tracker<T> {
	readonly #owner = {};
	readonly #competitors = new CompetitorRegistry();
	readonly #competitorsRef = new WeakRef(this.#competitors);
	#value: T;
	#revision = 0;

	constructor(initial: T) {
		this.#value = initial;
	}

	get value(): T {
		return this.#value;
	}

	get revision(): number {
		return this.#revision;
	}

	beginChange(): Change<T> {
		const context = createContext(this.#competitorsRef, this.#owner, this.#revision, this.#value, false, this.#value);
		this.#competitors.open(context);
		return new ChangeImpl(context);
	}

	prepareReplace(value: T): Prepared<T> {
		// Not tracked: materialization below releases the context before this returns, as `prepare()` does.
		const context = createContext(this.#competitorsRef, this.#owner, this.#revision, value, true, this.#value);
		context.status.value = "prepared";
		try {
			return materializePrepared<T>(context);
		} catch (error) {
			context.status.value = "aborted";
			clearContext(context);
			throw error;
		}
	}

	adopt(prepared: Prepared<T>): void {
		const context = PREPARED.get(prepared as object);
		if (context?.owner !== this.#owner) throw new Error("Prepared change belongs to a different tracker");
		if (context.status.value === "consumed") throw new Error("Prepared change has already been used");
		if (context.status.value === "aborted") throw new Error("Prepared change has been aborted");
		if (context.status.value === "stale") throw new Error("Prepared change is stale");
		if (context.status.value !== "prepared") throw new Error("Prepared change is not ready");
		if (context.baseRevision !== this.#revision) {
			context.status.value = "stale";
			clearContext(context);
			throw new Error("Prepared change is stale");
		}

		if (this.#value !== prepared.base) {
			context.status.value = "stale";
			throw new Error("Prepared change is stale");
		}
		// Materialization happened during prepare. Adoption is an infallible pointer
		// swap so storage failure can discard the candidate without touching authority.
		this.#value = prepared.value;
		context.status.value = "consumed";
		this.#revision += 1;
		this.#competitors.invalidate(context);
	}
}

/** Take immutable ownership of an alias-free strict-JSON root in O(1). */
export function track<T extends object>(initial: T): Tracker<T> {
	return new TrackerImpl(initial);
}

/**
 * Append `text` to the string at `draft[key]`, costing O(text.length). The change is recorded as one append op
 * (several appends to the same key in one change join into one op) without comparing the old and new strings. A plain
 * assignment such as `draft[key] += text` gives the same op, but `prepare()` then has to check that the new string
 * extends the old one, which reads the whole string: O(length) per change. A plain assignment or deletion of the key in
 * the same change falls back to that check.
 */
export function appendText<T extends object>(draft: Draft<T>, key: StringKeys<T>, text: string): void {
	// Trust boundary: JavaScript callers can pass any object and key; the types cover TypeScript callers.
	const node = (draft as Record<PropertyKey, unknown>)[NODE] as OverlayNode | undefined;
	if (node === undefined) throw new TypeError("appendText() needs a draft");
	assertWritable(node.context);
	const name = String(key);
	const current = Array.isArray(nodeBase(node)) || !objectHas(node, name) ? undefined : objectValue(node, name);
	if (typeof current !== "string") throw new TypeError(`appendText() needs a string at ${JSON.stringify(name)}`);
	if (text.length === 0) return;
	// The op and the new value keep the text; a copy, so they never keep a larger string the caller cut it from alive.
	const owned = ownedSlice(text, 0);
	const appended = node.appends?.get(name) ?? (hasObjectWrite(node, name) ? undefined : "");
	setObjectWrite(node, name, current + owned);
	markDirty(node);
	if (appended !== undefined) {
		node.appends ??= new Map();
		node.appends.set(name, appended + owned);
	}
}

function materializePrepared<T extends object>(context: OverlayContext): PreparedImpl<T> {
	const operations = ensureOperations(context);
	const base = context.baseValue as T;
	// Operation payloads are already detached from the mutable overlay. The
	// resulting revision and public batch intentionally share those payloads under
	// the trusted immutable-transfer contract.
	const value =
		operations.length === 0
			? base
			: context.simpleObjectMaterialization
				? (cloneNode(context.root!) as T)
				: materializeOperations(base, operations);
	const prepared = new PreparedImpl(context, value, operations);
	if (context.nodes.length > 4_096) releaseOverlayReferences(context);
	else clearContext(context);
	return prepared;
}

function materializeOperations<T extends object>(base: T, operations: readonly Op[]): T {
	for (const operation of operations) {
		// Native splice/permutation remains faster for large structural batches.
		if (operation[0] === "p" || operation[0] === "m") return applyImmutable(base, operations);
	}
	return applyImmutableTrusted(base, operations);
}

function ensureOperations(context: OverlayContext): Op[] {
	if (context.ops !== undefined) return context.ops;
	assertReadable(context);
	if (context.replacement) {
		// `prepareReplace` materializes in the same synchronous call that created the context, so `baseValue` is still the
		// tracker's current value here.
		const base = context.baseValue;
		context.replacementNoop =
			base !== undefined && equalJson(base as unknown as JsonValue, nodeBase(context.root!) as JsonValue);
		context.ops = context.replacementNoop ? [] : [["r", nodeBase(context.root!)]];
	} else context.ops = emitOperations(context);
	return context.ops;
}
