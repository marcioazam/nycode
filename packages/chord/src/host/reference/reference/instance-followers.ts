// The readers of a binding's object's named queries (slice 14 §3.2): each is told what they read changed: when the
// object has another live instance than the one it was told of last (a restart's successor), or (a facade) some of
// its `queries` members moved or stopped serving (`ChordObject.queriesChanged`).

import { SmallSet } from "../../../small-set.ts";
import type { QueriesChange, QueryFollower } from "../../queries/named-query.ts";

/** What a reference tells its named queries' readers when its object has another live instance: shared, never written. */
const ANOTHER_INSTANCE: QueriesChange = { kind: "instance" };

/** A binding's query followers, and the instance they were told of last. */
export class InstanceFollowers {
	// Most references have one reader of its named queries: no `Set` for it (184 B for as long as it reads).
	readonly #followers = new SmallSet<QueryFollower>();
	/** The instance they were told of last, held weakly: an ended instance is kept by nothing here. */
	#told: WeakRef<object> | undefined;

	/**
	 * Tells `follower` of what its object's named queries read from now on, until `unfollow`;
	 * `instance`, the one live now, counts as told when none was yet.
	 */
	follow(follower: QueryFollower, instance: unknown): void {
		this.#followers.add(follower);
		if (this.#told === undefined && typeof instance === "object" && instance !== null) {
			this.#told = new WeakRef(instance);
		}
	}

	/** Stops telling `follower`. */
	unfollow(follower: QueryFollower): void {
		this.#followers.delete(follower);
	}

	/** Tells the followers what they read changed. */
	changed(change: QueriesChange): void {
		if (this.#followers.size === 0) return;
		for (const follower of this.#followers.snapshot()) follower.queriesChanged(change);
	}

	/**
	 * Tells the followers of `instance` when it is another live one (not of none: a provider's own reads retire with
	 * its attempt, a facade's readers are told at its seal).
	 */
	told(instance: unknown): void {
		if (this.#followers.size === 0) return;
		// A live instance is an object (an attempt, a remote object's binding).
		if (typeof instance !== "object" || instance === null || instance === this.#told?.deref()) return;
		this.#told = new WeakRef(instance);
		this.changed(ANOTHER_INSTANCE);
	}
}
