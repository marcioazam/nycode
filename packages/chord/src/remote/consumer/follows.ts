// What a remote object's references follow (ERNDL-1242): per-member counts, the numbered follow sets its provider is
// told, and the fence deciding whether a snapshot or fresh start made for a set is this object's (design §22).

import { NO_ITEMS } from "../../lists.ts";

/** Whether two ascending lists of indexes are the same. */
export function sameIndexes(a: readonly number[], b: readonly number[]): boolean {
	if (a.length !== b.length) return false;
	// A loop, no closure: every hold asks it, most with two empty sets.
	for (let at = 0; at < a.length; at++) if (a[at] !== b[at]) return false;
	return true;
}

/**
 * The follow tracking of one remote object: how many of its references follow each followed member now, by name (only
 * members some reference follows have an entry); the followed members its provider was last told it follows (`hold.
 * follows`, `follow`), as indexes into the object's version's sorted state members, ascending, and that set's number
 * (one more per set, 0 before the first); per followed member it was told, the number of the set that started it (the
 * fence, design §22: a fresh start or a `bound` snapshot of the member made for an older set is not its); and whether
 * a `follow` is queued (a microtask after the first change). Made by the object's first follow (most never follow).
 */
export class Follows {
	readonly counts = new Map<string, number>();
	told: readonly number[] = NO_ITEMS;
	n = 0;
	readonly startedAt = new Map<string, number>();
	telling = false;
	/** The sorted state member names of the object's version, which the follow sets' indexes point into. */
	readonly #names: readonly string[];

	constructor(names: readonly string[]) {
		this.#names = names;
	}

	/**
	 * Counts one reference following `member` now, or no longer: whether the followed set changed, so a `follow` is to
	 * be queued (unfollowing and following again in one turn tells nothing).
	 */
	count(member: string, followed: boolean): boolean {
		const count = (this.counts.get(member) ?? 0) + (followed ? 1 : -1);
		if (count === 0) this.counts.delete(member);
		else this.counts.set(member, count);
		return (count === 1 && followed) || count === 0;
	}

	/** The followed members the references follow now, as indexes into the version's sorted state members, ascending. */
	now(): readonly number[] {
		if (this.counts.size === 0) return NO_ITEMS;
		const names = this.#names;
		const indexes: number[] = [];
		for (let index = 0; index < names.length; index++) if (this.counts.has(names[index]!)) indexes.push(index);
		return indexes;
	}

	/**
	 * Applies `now` as the next numbered set the provider is told: a member followed now and not before starts with
	 * this set's number (its fresh start waits). Returns the names of the members no longer followed: their replicas
	 * let go of their values (and drop what still arrives for them).
	 */
	apply(now: readonly number[]): readonly string[] {
		const before = this.told;
		const n = ++this.n;
		this.told = now;
		const names = this.#names;
		// Both ascending: one merge walk finds the members started and gone, O(both), no search per member.
		const gone: number[] = [];
		let at = 0;
		for (const index of now) {
			while (at < before.length && before[at]! < index) gone.push(before[at++]!);
			if (at < before.length && before[at] === index) at++;
			else this.startedAt.set(names[index]!, n);
		}
		while (at < before.length) gone.push(before[at++]!);
		if (gone.length === 0) return NO_ITEMS;
		const names_ = gone.map((index) => {
			const name = names[index]!;
			this.startedAt.delete(name);
			return name;
		});
		return names_;
	}

	/**
	 * Whether what the provider made of followed member `member` for follow set `n` (a fresh start, a snapshot) is
	 * this object's: it follows the member since a set no later than `n` (the provider had applied the set that
	 * started it; the fence). A start a relay's re-hold made carries that hold's set, a later one.
	 */
	startsAt(member: string, n: number): boolean {
		const started = this.startedAt.get(member);
		return started !== undefined && n >= started;
	}
}
