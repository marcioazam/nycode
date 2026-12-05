// The open and competing drafts of one tracker: adopting one change makes the others stale at once.
import { releaseOverlayReferences } from "./lifecycle.ts";
import type { OverlayContext } from "./state/overlay-types.ts";

/**
 * Open drafts are tracked so that adopting one change makes its open competitors stale at once. Prepared contexts need
 * no tracking: `prepare()` releases their overlay, and `adopt()` rejects them by revision.
 *
 * The most recent open context is held strongly in `#open`: with one transaction at a time per tracker, the common case,
 * that is the only one, and it costs no `WeakRef` (each `WeakRef` target survives the scavenges of the current job, and
 * V8 then pretenures the context allocation site). A second `open()` while one is open moves the older context
 * into `#competitors` through a `WeakRef`, so a draft the caller drops can be collected. A dropped draft that was never
 * settled stays held by `#open` until the tracker's next `open()` or `invalidate()`: at most one per tracker.
 */
export class CompetitorRegistry {
	#open: OverlayContext | undefined;
	#competitors: Set<WeakRef<OverlayContext>> | undefined;
	#pruneBudget = 256;

	/** Records `context` as the open draft; the previous open draft becomes a weakly held competitor. */
	open(context: OverlayContext): void {
		if (this.#open !== undefined) this.#demote(this.#open);
		this.#open = context;
	}

	/** Forgets `context` once it is prepared, aborted or released. */
	release(context: OverlayContext): void {
		if (this.#open === context) this.#open = undefined;
		else if (context.registryRef !== undefined) this.#competitors?.delete(context.registryRef);
		context.registryRef = undefined;
	}

	/** Makes every tracked draft but `winner` stale, once `winner` has been adopted. */
	invalidate(winner: OverlayContext): void {
		const open = this.#open;
		const competitors = this.#competitors;
		this.#open = undefined;
		this.#competitors = undefined;
		this.#pruneBudget = 256;
		if (open !== undefined) staleCompetitor(open, winner);
		if (competitors === undefined) return;
		for (const reference of competitors) {
			const context = reference.deref();
			if (context !== undefined) staleCompetitor(context, winner);
		}
	}

	#demote(context: OverlayContext): void {
		const reference = new WeakRef(context);
		context.registryRef = reference;
		this.#competitors ??= new Set();
		this.#competitors.add(reference);
		this.#pruneBudget -= 1;
		if (this.#pruneBudget === 0) {
			for (const entry of this.#competitors) {
				if (entry.deref() === undefined) this.#competitors.delete(entry);
			}
			this.#pruneBudget = Math.max(256, this.#competitors.size);
		}
	}
}

function staleCompetitor(context: OverlayContext, winner: OverlayContext): void {
	if (context === winner) return;
	if (context.status.value === "open" || context.status.value === "prepared") context.status.value = "stale";
	// Adoption must not walk every node touched by a competing draft. Drop the
	// context's strong overlay references in O(1); externally retained proxies
	// still see the stale status and are reclaimed with their holders.
	context.registryRef = undefined;
	releaseOverlayReferences(context);
}
