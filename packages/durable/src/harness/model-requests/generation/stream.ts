// One streamed model request: the provider payload hooks and the throttled partial commits.

import type { Api, AssistantMessage, Message, Model, SimpleStreamOptions } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import { copyJson } from "@nycode/chord/json";
import { LiveDoc, PROGRESS_COMMIT } from "../../documents/live.ts";
import { PartialChanges, type PartialMessage } from "../partial-changes.ts";
import type { Runtime } from "./types.ts";

/** The `beforeProviderRequest` replacement chain over one provider request body. */
export async function providerPayload(
	runtime: Runtime,
	model: Model<Api>,
	payload: unknown,
	context: Context,
): Promise<unknown> {
	let current = payload;
	await runtime.hooks.each("beforeProviderRequest", async (hook) => {
		const replaced = await hook({ model, payload: current }, runtime, context);
		if (replaced !== undefined) current = replaced.payload;
	});
	return current;
}

/**
 * Stream one request and return the terminal message. Partials commit as trailing writes at most every
 * `progress.partialIntervalMs` (default 100 ms) with one commit in flight, deferred (`PROGRESS_COMMIT`); `finally` stops
 * the throttle and awaits that commit, so no stale partial lands after the outcome. A commit appends what text and
 * thinking grew by and applies the argument changes since the last one (`PartialChanges`), so its cost follows the new
 * text, not the strings' length.
 */
export async function streamResponse(
	runtime: Runtime,
	model: Model<Api>,
	messages: readonly Message[],
	options: SimpleStreamOptions,
	attempt: number,
	context: Context,
): Promise<AssistantMessage> {
	const interval = runtime.settings.progress.partialIntervalMs;
	let pending: AssistantMessage | undefined;
	let timer: (() => void) | undefined;
	let inFlight: Promise<void> | undefined;
	let stopped = false;
	const changes = new PartialChanges();
	const flush = (): void => {
		timer = undefined;
		const partial = pending;
		pending = undefined;
		if (partial === undefined || stopped) return;
		inFlight = (async () => {
			// Copy synchronously: the provider keeps mutating its partial. The changes since the last commit belong to it.
			// `copyJson()` returns untyped JSON; a copy of a message is that message's JSON representation.
			const message = copyJson(partial, { omitUndefinedProperties: true }) as PartialMessage;
			const taken = changes.take(message);
			try {
				await runtime.commit(
					async (tx) => {
						const live = await tx.doc(LiveDoc, runtime.conversationId);
						live.generation ??= { attempt };
						changes.commit(live.generation, message, taken);
						return undefined;
					},
					context,
					PROGRESS_COMMIT,
				);
			} catch (error) {
				changes.restore(taken);
				throw error;
			}
		})()
			.catch((error: unknown) => {
				// Rejections after an abort mark or close are expected; the committed state stays consistent.
				if (!runtime.signal.aborted) runtime.report(error);
			})
			.finally(() => {
				inFlight = undefined;
				if (pending !== undefined && !stopped) timer = runtime.setTimer(flush, interval);
			});
	};
	try {
		const events = runtime.models.streamSimple(model, { messages: [...messages] }, options);
		let last: AssistantMessage | undefined;
		for await (const event of events) {
			// A partial without content, such as nycode-ai's opening `start` event, shows nothing; a deferred response
			// never gets past it, so it never leaves a partial.
			if (event.type === "done" || event.type === "error" || event.partial.content.length === 0) continue;
			changes.observe(event);
			pending = event.partial;
			last = event.partial;
			if (timer === undefined && inFlight === undefined) timer = runtime.setTimer(flush, interval);
		}
		// The iteration ends after `end()` resolved the result, if it ever does: a stream that stops without a `done` or
		// `error` event and without a result would leave `result()` pending forever, and the run with it. A resolved
		// promise listed first wins the race.
		const final = await Promise.race([events.result(), Promise.resolve(undefined)]);
		return final ?? endedWithoutFinalEvent(model, last, runtime.now());
	} finally {
		stopped = true;
		timer?.();
		await inFlight;
	}
}

/**
 * The error answer for a stream that stopped without a final event: what streamed stays as its content, and the text
 * matches the retry policy's "ended without" pattern, since a dropped stream is as transient as a dropped connection.
 */
function endedWithoutFinalEvent(
	model: Model<Api>,
	last: AssistantMessage | undefined,
	timestamp: number,
): AssistantMessage {
	return {
		role: "assistant",
		content: last?.content ?? [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage: "The model stream ended without a final event",
		timestamp,
	};
}
