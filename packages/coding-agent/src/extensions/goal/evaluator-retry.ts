/** Small pieces of the evaluator's call and retry loop. */

import type { ExtensionContext } from "../../core/extensions/types.ts";

/** Claude's prompt hooks allow 30 s, but the evaluator reads up to half a 1M-token window;
 * a slow evaluator is still an error, not a stall. */
const EVALUATOR_TIMEOUT_MS = 90_000;

/** Esc aborts the run's signal; a late verdict must not queue a goal turn into a run the user stopped. */
export function evaluationSignal(ctx: ExtensionContext): AbortSignal {
	const deadline = AbortSignal.timeout(EVALUATOR_TIMEOUT_MS);
	return ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline;
}

/** The evaluator's reply hit its token cap before a verdict could be read. */
export class TruncatedVerdict extends Error {
	constructor(text: string) {
		super(
			text
				? `verdict cut off at the token cap: ${text.slice(0, 200)}`
				: "verdict cut off at the token cap before any text",
		);
	}
}

/** Resolves after `ms`, or rejects at once when the signal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
