// What holds an object (`Holder`) and what the object tells its holders it leaves (`Removal`).

import type { Context } from "../../../context/index.ts";
import type { ChordError, FailureCause } from "../../../data/index.ts";
import type { Caller } from "../../call-context/ctx.ts";
import type { AnyHost } from "../../host.ts";
import type { MembersChange } from "../../queries/named-query.ts";
import type { CheckedParams } from "../../reference/reference/target.ts";
import type { ChordObject } from "../object.ts";

/** What holds an object: a reference's binding, or a hold arriving over a link. */
export interface Holder {
	/** The object whose attempt declared the reference: it checks its dependencies again when this object changes. */
	readonly dependent: ChordObject | undefined;
	/** Whom the reference acts for, with its origin's incarnation (`host.references`). */
	readonly caller: Caller;
	/** The consumer's contract version and fingerprint (its request's): the provider binds it or it waits unbound. */
	readonly contract: { readonly version: number; readonly fingerprint: string };
	/** Whether presence lists show it (§19): not a restart's readiness binding, which is no consumer of its own. */
	readonly listed: boolean;
	/**
	 * Inside a batch, before `moved`: what it follows of the object changed (`ChordObject.followed`): a reference moves its
	 * members' subscriptions to the new instance, or keeps their last values; a hold over a link has nothing to do here.
	 */
	retarget(): void;
	/** Whether `retarget` moves anything (a reference whose members or keys were used): it then runs in a batch. */
	readonly following: boolean;
	/**
	 * The followed members it follows now, each once (ERNDL-1242: a watched `listOf` member, a hold whose consumer
	 * follows it): its object counts them from its `hold` to its release, told of each change by `memberFollowed`.
	 */
	followedMembers(): readonly string[];
	/** The object's state (`state`) changed: an attempt started after a failure, it went live, or it failed. */
	moved(): void;
	/**
	 * Some of the object's re-exposed `queries` members moved or stopped serving (`ChordObject.queriesChanged`): a
	 * reference's readers of them read again, or keep their last values.
	 */
	queriesChanged(change: MembersChange): void;
	/** The object ended with `error`. */
	end(error: ChordError): void;
	/**
	 * The object ended because a reload removed its type (slice 7b §6): the holder's request is not ended; it waits
	 * unbound with `removal.cause` (`not_served`) until a publication serves the name again.
	 */
	removed(removal: Removal): void;
}

/**
 * What an object tells holders it leaves: why they wait (`not_served` after a removal, `contract_mismatch` after a
 * version refusal), its params (they place their requests again) and its context. A reference keeps its last values
 * meanwhile and moves its subscriptions to the next object of the identity that serves its version (one frame).
 */
export type Removal = {
	readonly cause: FailureCause;
	readonly host: AnyHost;
	readonly params: CheckedParams;
	readonly context: Context;
};
