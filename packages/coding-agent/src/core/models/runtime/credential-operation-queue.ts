import { raceWithAbortSignal } from "../../../async/abort.ts";

/** Runs the credential operations of one provider one at a time, in call order. */
export class CredentialOperationQueue {
	readonly #tails = new Map<string, Promise<unknown>>();

	/**
	 * Queue `task` behind the earlier operations of `providerId`. The returned promise settles with the task, or
	 * rejects when `signal` aborts before the task starts; a failed earlier operation does not block later ones.
	 */
	enqueue<T>(providerId: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
		const previous = this.#tails.get(providerId) ?? Promise.resolve();
		let markStarted: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const operation = (async () => {
			await previous.catch(() => {});
			signal.throwIfAborted();
			markStarted?.();
			return task();
		})();
		const tail = operation.catch(() => {});
		this.#tails.set(providerId, tail);
		void tail.then(() => {
			if (this.#tails.get(providerId) === tail) this.#tails.delete(providerId);
		});
		return raceWithAbortSignal(started, signal).then(() => operation);
	}
}
