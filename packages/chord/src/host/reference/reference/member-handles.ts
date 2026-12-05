// The members a reference exposes besides its methods, events and queries (§7): a state member, a keyed member and the
// key a factory pinned with `at(key)`, each a handle that goes through its `Binding`; and what Chord resolves a
// member's value to (`resolveKeyed`, `resolveWatchable`).

import type { Context } from "../../../context/index.ts";
import type { Contract, KindShape } from "../../../contracts/index.ts";
import { currentVersion, keyOfAddress, takesNoArgs } from "../../../contracts/internal.ts";
import { ChordError } from "../../../data/index.ts";
import { invalid } from "../../../data/internal.ts";
import { Keyed, type KeyedSlot, type SealToken, Singleton } from "../../../documents/internal.ts";
import type { JsonValue } from "../../../json.ts";
import { Constant, type DeriveSource, Source } from "../../../state/internal.ts";
import { storedText } from "../../../store/columns/text.ts";
import type { Watch, Watchable } from "../../../watch.ts";
import { ReferenceCached } from "../../cached/cached-member.ts";
import type { KeyedBinding } from "../../members/members.ts";
import { ReferenceOrdered } from "../../ordered/ordered-member.ts";
import { referenceQueries } from "../../queries/named-query.ts";
import type { ReferenceState } from "../ref-state.ts";
import type { Binding } from "../reference.ts";
import { ReferenceEvents } from "../reference-events.ts";
import type { Reference } from "./shapes.ts";

/** A state member of a reference: the provider's member, followed through this reference. */
export class ReferenceMember {
	readonly #binding: Binding;
	readonly #member: string;

	constructor(binding: Binding, member: string) {
		this.#binding = binding;
		this.#member = member;
	}

	get value(): JsonValue {
		return this.source.value;
	}

	watch(context: Context): Promise<Watch<JsonValue>> {
		return this.#binding.watch(this.#member, context);
	}

	/** The provider's member: a source or a constant. */
	get source(): DeriveSource {
		return this.#binding.member(this.#member);
	}
}

/**
 * A keyed member of a reference (slice 6a §12): reads by key behave as calls (they wait while loading). A host-keyed
 * one takes addresses of its kind (checked: a trust boundary for JavaScript callers) and reads the provider's slot by
 * their canonical keys.
 */
export class ReferenceKeyed {
	readonly #binding: Binding;
	readonly #member: string;
	/** The host kind the member's keys are addresses of; `undefined` for string keys. */
	readonly kind: (KindShape & { readonly kind: string }) | undefined;

	constructor(binding: Binding, member: string, kind: (KindShape & { readonly kind: string }) | undefined) {
		this.#binding = binding;
		this.#member = member;
		this.kind = kind;
	}

	/** The provider slot's key of a key the consumer gave: an address's canonical key, or the string itself. */
	#key(key: unknown): string {
		const kind = this.kind;
		// A string-keyed member's keys are strings (its type).
		if (kind === undefined) return key as string;
		const stored = keyOfAddress(kind, key);
		if (stored === undefined) throw invalid("args", `${this.#member}: expected an address of ${kind.kind}`);
		return storedText(stored, `${this.#member}: key`);
	}

	/** The provider's slot: the ultimate provider's, through re-exposures (rule 22). */
	get slot(): KeyedSlot {
		return this.#binding.keyedSlot(this.#member);
	}

	/** This member as another object re-exposing it has it: its keys held through this reference. */
	get keyed(): KeyedBinding {
		return { kind: "reexposed", binding: this.#binding, member: this.#member, key: this.kind?.kind };
	}

	async get(raw: unknown, context: Context): Promise<JsonValue | undefined> {
		const key = this.#key(raw);
		await this.#binding.hydrated(context);
		const slot = this.slot;
		const map = this.#binding.keyedMapping(this.#member);
		const value = await slot.get(key, ownAccess(slot), context);
		return map === undefined || value === undefined ? value : map(value);
	}

	/**
	 * A watch of the document at `key` across the object's attempts (it holds the key through the object), `undefined`
	 * when absent; it ends with this reference.
	 */
	async watch(raw: unknown, context: Context): Promise<Watch<JsonValue> | undefined> {
		const key = this.#key(raw);
		await this.#binding.firstValues(context);
		const slot = this.slot;
		if ((await slot.get(key, ownAccess(slot), context)) === undefined) return undefined;
		// Mapped to its version when older (slice 7b §7), across its object's instances (`ReferenceKeys`).
		const held = await this.#binding.pinKey(this.#member, key, context);
		// Retired between the read and now: absent.
		if (slot.current(slot.key(key)) === undefined) {
			held.release();
			return undefined;
		}
		let watch: Watch<JsonValue>;
		try {
			watch = held.source.openWatch(context);
		} catch (error) {
			held.release();
			throw error;
		}
		void watch.closed.then(held.release);
		return this.#binding.follow(watch);
	}

	at(key: unknown): Watchable<JsonValue> {
		// The pinned key's values are the member's documents.
		return this.#binding.at(this.#member, this.#key(key)) as unknown as Watchable<JsonValue>;
	}
}

/** A consumer reads its provider's keyed documents as the provider's own code may: current version, own token. */
function ownAccess(slot: KeyedSlot): { readonly token: SealToken; readonly version: number } {
	return { token: slot.owner.own, version: slot.definition.current.version };
}

/** Where a `ref.member.at(key)` stands: not held yet, held on the object's keyed member, or released for good. */
type AtState =
	| { readonly kind: "unpinned" }
	| { readonly kind: "pinned"; readonly source: DeriveSource; readonly release: () => void }
	| { readonly kind: "released" };

/**
 * `ref.member.at(key)`: the key's source across the object's attempts once the reference is bound and the key held
 * (`pin`), until the reference ends (`release`, exactly once): then it drops the source (a retained reference keeps no
 * provider).
 */
export class KeyedMemberAt {
	readonly #binding: Binding;
	readonly member: string;
	readonly key: string;
	#state: AtState = { kind: "unpinned" };

	constructor(binding: Binding, member: string, key: string) {
		this.#binding = binding;
		this.member = member;
		this.key = key;
	}

	/** The key's source; `not_ready` before it is held, `released` after. */
	get source(): DeriveSource {
		const state = this.#state;
		if (state.kind === "pinned") return state.source;
		const what = `${this.member}.at(${this.key})`;
		if (state.kind === "released") throw new ChordError({ code: "released", message: `${what}: released` });
		throw new ChordError({ code: "not_ready", message: `${what}: not loaded yet` });
	}

	get value(): JsonValue {
		return this.source.value;
	}

	async watch(context: Context): Promise<Watch<JsonValue>> {
		return this.#binding.follow(this.source.openWatch(context));
	}

	/**
	 * Holds the key through `binding` (once), loaded, mapped to an older binding's version (slice 7b §7); nothing once
	 * released (a hold that lands then is released).
	 */
	async pin(binding: Binding, context: Context): Promise<void> {
		if (this.#state.kind !== "unpinned") return;
		const held = await binding.pinKey(this.member, this.key, context);
		if (this.#state.kind !== "unpinned") {
			held.release();
			return;
		}
		this.#state = { kind: "pinned", source: held.source, release: held.release };
	}

	/** Releases the pin and drops the source (once). */
	release(): void {
		const state = this.#state;
		this.#state = { kind: "released" };
		if (state.kind === "pinned") state.release();
	}
}

/**
 * What a keyed member's value is (slice 6a §12): a keyed document handle's slot, or a reference's keyed member
 * (re-exposed); `undefined` for anything else.
 */
export function resolveKeyed(value: unknown): KeyedBinding | undefined {
	if (value instanceof Keyed) return { kind: "own", slot: value.slot };
	if (value instanceof ReferenceKeyed) return value.keyed;
	return undefined;
}

/**
 * The watchable Chord follows behind a state member or a derive source (Q14): a source or a constant itself, a
 * singleton handle's slot, a reference member's provider member, a keyed member's pinned key (a key source itself for
 * `handle.at(key)`); `undefined` for anything else, a native watchable included.
 */
export function resolveWatchable(value: unknown): DeriveSource | undefined {
	if (value instanceof Singleton) return value.slot;
	if (value instanceof ReferenceMember) return value.source;
	if (value instanceof KeyedMemberAt) return value.source;
	if (value instanceof Source || value instanceof Constant) return value;
	return undefined;
}

/** Callbacks `buildReference` binds onto the plain reference object exposed to consumers. */
export type ReferenceHooks = {
	readonly release: () => void;
	readonly retry: () => void;
	readonly watchableState: () => ReferenceState;
	readonly exposes: (member: string) => boolean;
	readonly granted: () => ReadonlySet<string>;
	readonly wasLive: () => boolean;
	readonly wasLiveKey: symbol;
	readonly call: (member: string, args: unknown, context: Context) => Promise<unknown>;
};

/** Builds the plain reference object of `binding` from `contract`'s member lists. */
export function buildReference(binding: Binding, contract: Contract, hooks: ReferenceHooks): Reference<Contract> {
	const reference: Record<string, unknown> = { release: hooks.release, retry: hooks.retry };
	Object.defineProperty(reference, "state", { get: hooks.watchableState, enumerable: true });
	const { members, grantable } = currentVersion(contract);
	// A grantable member is there while granted (slice 15 §1.4), the same object each time; the others always.
	const expose = (member: string, value: unknown): void => {
		if (!grantable.has(member)) reference[member] = value;
		else {
			const get = () => (hooks.exposes(member) ? value : undefined);
			Object.defineProperty(reference, member, { get, enumerable: true });
		}
	};
	for (const member of members.events.keys()) expose(member, new ReferenceEvents(binding, member));
	for (const member of members.state.keys()) expose(member, new ReferenceMember(binding, member));
	for (const [member, { key }] of members.keyed) reference[member] = new ReferenceKeyed(binding, member, key);
	for (const [member, queries] of members.queries) reference[member] = referenceQueries(binding, member, queries);
	for (const [member, data] of members.ordered) reference[member] = new ReferenceOrdered(binding, member, data);
	for (const [member, facts] of members.cached) reference[member] = new ReferenceCached(binding, member, facts.keys());
	for (const [member, method] of members.methods) {
		// A method without arguments omits them; `null` is their internal and wire form.
		expose(
			member,
			takesNoArgs(method)
				? async (context: Context) => hooks.call(member, null, context)
				: async (args: unknown, context: Context) => hooks.call(member, args, context),
		);
	}
	if (contract.kind === "remote") {
		Object.defineProperty(reference, "granted", { get: hooks.granted, enumerable: true });
		Object.defineProperty(reference, hooks.wasLiveKey, { get: hooks.wasLive });
	}
	// Built from the contract's own member lists.
	return reference as Reference<Contract>;
}
