// The Session's mutation line: one job at a time, outcomes delivered in line order, bounded in outstanding jobs.
import { SessionFailed } from "../../errors.ts";

/** A line job's result: its value, delivered once `after`, the publication of its commit, settles, if it has one. */
export type Ran<T> = { readonly value: T; readonly after?: Promise<void> };

/** A job on the line: its index in line order, and whether a touch of it waited for an unpublished writer. */
export type Job = {
	readonly index: number;
	hit: boolean;
	/** Called once its outcome settles: its commit published, or never to be (`onJobEnd()`). */
	ends?: (() => void)[];
};

/**
 * Jobs admitted to the line whose outcome is not delivered yet, beyond which the line waits. A count, not bytes: what
 * waits is bounded by what one commit can hold (tool output by its output limits), times the count.
 */
const MAX_OUTSTANDING = 256;

const ignore = (): void => {};

/**
 * The line of one Session. A job runs when the jobs before it ended its line part, and its outcome is delivered in line
 * order: once the jobs before it have theirs, and once its commit, if it admitted one, is published. A failure of the
 * Session fixes a boundary (`recordFailure()`): the jobs after it that have no outcome of their own get `SessionFailed`.
 */
export class MutationLine {
	/** The Session's failure so far: the line reads it to poison the outcomes after a failure's boundary. */
	readonly #failure: () => { readonly error: unknown } | undefined;
	/** The end of the last line job: the line runs one job at a time. */
	#tail: Promise<void> = Promise.resolve();
	/** Line index of the next job; outcomes are delivered in this order. */
	#nextIndex = 0;
	/** The job on the line, while one runs: its index, and whether it waited at a gate. */
	#current: Job | undefined;
	/** Settles once every job so far has its outcome delivered. */
	#fence: Promise<void> = Promise.resolve();
	#lastDelivered = -1;
	/** Jobs that started on the line and have no outcome delivered yet (`MAX_OUTSTANDING`). */
	#outstanding = 0;
	#room: PromiseWithResolvers<void> | undefined;
	/** The line index whose outcome the failure is: every later job's outcome is `SessionFailed`, except `#ownOutcomes`. */
	#failAt: number | undefined;
	/** Later jobs whose outcome is their own error all the same: the other parts of a storage call that rejected. */
	readonly #ownOutcomes = new Set<number>();

	constructor(failure: () => { readonly error: unknown } | undefined) {
		this.#failure = failure;
	}

	/** The job on the line, while one runs. */
	get current(): Job | undefined {
		return this.#current;
	}

	/** Jobs whose outcome is not delivered yet, for tests that bound memory. */
	get outstanding(): number {
		return this.#outstanding;
	}

	/** A touch of the job on the line waited for an unpublished writer: its outcome is not exempt (`enqueue()`). */
	markHit(): void {
		if (this.#current !== undefined) this.#current.hit = true;
	}

	/**
	 * The Session failed: fix the boundary. `at` is the line index of the job whose outcome the failure is, by default the
	 * job on the line, else the last one delivered; every later job's outcome becomes `SessionFailed`, except those in
	 * `own`, which keep their own error.
	 */
	recordFailure(at: number | undefined, own: readonly number[] | undefined): void {
		this.#failAt = at ?? this.#current?.index ?? this.#lastDelivered;
		if (own !== undefined) for (const index of own) this.#ownOutcomes.add(index);
	}

	/**
	 * Run `job` on the line, after the jobs before it, and deliver its outcome in line order: once the jobs before it
	 * have theirs, and once its commit, if it admitted one, is published. With `exempt`, a job that admitted no commit and
	 * waited at no gate is delivered as soon as it has its outcome: it is equivalent to having run before every
	 * unpublished commit. A job
	 * whose outcome comes after the one a failure is gets `SessionFailed` instead. At most `MAX_OUTSTANDING` jobs wait
	 * for their delivery; beyond it the line waits.
	 */
	enqueue<T>(work: (index: number) => Promise<Ran<T>>, exempt = false): Promise<T> {
		const job: Job = { index: this.#nextIndex++, hit: false };
		const ran = this.#tail.then(async () => {
			while (this.#outstanding >= MAX_OUTSTANDING) {
				this.#room ??= Promise.withResolvers();
				await this.#room.promise;
			}
			this.#outstanding++;
			return this.#onLine(job, work);
		});
		this.#tail = ran.then(ignore, ignore);
		const outcome = ran.then(
			(result) => {
				if (result.after === undefined) {
					this.#ended(job);
					return result.value;
				}
				return result.after.then(
					() => {
						this.#ended(job);
						return result.value;
					},
					(error: unknown) => {
						this.#ended(job);
						throw error;
					},
				);
			},
			(error: unknown) => {
				this.#ended(job);
				throw error;
			},
		);
		// Delivered later, after the outcomes before it: handled now, so an early rejection is not reported unhandled.
		outcome.catch(ignore);
		const fence = this.#fence;
		this.#fence = fence.then(() => outcome).then(ignore, ignore);
		const index = job.index;
		const deliver = (fenced: boolean) =>
			(fenced ? fence.then(() => outcome) : outcome).then(
				(value) => {
					this.#delivered(index, fenced);
					const poisoned = this.#poisoned(index);
					if (poisoned !== undefined) throw poisoned;
					return value;
				},
				(error: unknown) => {
					this.#delivered(index, fenced);
					throw this.#poisoned(index) ?? error;
				},
			);
		// Only a job without writes is exempt: one with writes waits for its own publication and the outcomes before it.
		return exempt
			? ran.then(
					(result) => deliver(job.hit || result.after !== undefined),
					() => deliver(job.hit),
				)
			: deliver(true);
	}

	/** Run a job of the Session's own upkeep on the line: no outcome to deliver, so no fence and no `SessionFailed`. */
	maintain<T>(work: (index: number) => Promise<T>): Promise<T> {
		const job: Job = { index: this.#nextIndex++, hit: false };
		const ran = this.#tail.then(() => this.#onLine(job, work));
		this.#tail = ran.then(ignore, ignore);
		return ran;
	}

	/**
	 * Call `end` once the outcome of the job on the line settles, its commit published or never to be; at once off the
	 * line.
	 */
	onJobEnd(end: () => void): void {
		const job = this.#current;
		if (job === undefined) {
			end();
			return;
		}
		if (job.ends === undefined) job.ends = [end];
		else job.ends.push(end);
	}

	/** `SessionFailed` when job `index` comes after the failure's boundary without an outcome of its own. */
	#poisoned(index: number): SessionFailed | undefined {
		const failure = this.#failure();
		if (failure === undefined || this.#failAt === undefined) return undefined;
		return index > this.#failAt && !this.#ownOutcomes.has(index) ? new SessionFailed(failure.error) : undefined;
	}

	/** The job's outcome settled: run what waited for it (`onJobEnd()`). */
	#ended(job: Job): void {
		const ends = job.ends;
		if (ends === undefined) return;
		job.ends = undefined;
		for (const end of ends) end();
	}

	/** Hold the line for job `index` until its line part, through admission, is done. Gates are its touches' own. */
	async #onLine<R>(job: Job, work: (index: number) => Promise<R>): Promise<R> {
		this.#current = job;
		try {
			return await work(job.index);
		} finally {
			this.#current = undefined;
		}
	}

	/** Job `index` has its outcome: let the line go on past `MAX_OUTSTANDING`. */
	#delivered(index: number, fenced: boolean): void {
		if (fenced) this.#lastDelivered = index;
		this.#outstanding--;
		const room = this.#room;
		if (room !== undefined && this.#outstanding < MAX_OUTSTANDING) {
			this.#room = undefined;
			room.resolve();
		}
	}
}
