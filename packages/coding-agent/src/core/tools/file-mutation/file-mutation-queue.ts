import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue = Promise.resolve();
let orderedResolution: Promise<unknown> = Promise.resolve();

function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ENOTDIR")
	);
}

async function getMutationQueueKey(filePath: string): Promise<string> {
	const resolvedPath = resolve(filePath);
	try {
		return await realpath(resolvedPath);
	} catch (error) {
		if (isMissingPathError(error)) {
			return resolvedPath;
		}
		throw error;
	}
}

/**
 * Run `fn` while holding the queue of every path in `filePaths`. The paths are resolved, deduplicated and taken in one
 * sorted order: two callers locking the same files in opposite orders cannot deadlock, and two names that resolve to
 * one file take its queue once instead of waiting on themselves.
 */
export async function withOrderedFileMutationQueues<T>(filePaths: readonly string[], fn: () => Promise<T>): Promise<T> {
	// Resolve in call order: a caller whose realpath calls settle later must still queue before the next caller.
	const resolved = orderedResolution.then(() => Promise.all(filePaths.map(getMutationQueueKey)));
	orderedResolution = resolved.catch(() => undefined);
	const keys = [...new Set(await resolved)].sort();
	const hold = (i: number): Promise<T> =>
		i === keys.length ? fn() : withFileMutationQueue(keys[i] as string, () => hold(i + 1));
	return hold(0);
}

/**
 * Serialize file mutation operations targeting the same file.
 * Operations for different files still run in parallel.
 */
export async function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	const registration = registrationQueue.then(async () => {
		const key = await getMutationQueueKey(filePath);
		const currentQueue = fileMutationQueues.get(key) ?? Promise.resolve();

		let releaseNext!: () => void;
		const nextQueue = new Promise<void>((resolveQueue) => {
			releaseNext = resolveQueue;
		});
		const chainedQueue = currentQueue.then(() => nextQueue);
		fileMutationQueues.set(key, chainedQueue);

		return { key, currentQueue, chainedQueue, releaseNext };
	});
	registrationQueue = registration.then(
		() => undefined,
		() => undefined,
	);

	const { key, currentQueue, chainedQueue, releaseNext } = await registration;
	await currentQueue;
	try {
		return await fn();
	} finally {
		releaseNext();
		if (fileMutationQueues.get(key) === chainedQueue) {
			fileMutationQueues.delete(key);
		}
	}
}
