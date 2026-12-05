// Running one call served here: its handler under the call's carrier (slice 9) and the reply it ends with.

import type { TelemetryContext } from "@nycode/telemetry";
import { type Context, withAbortSignal } from "../../context/index.ts";
import { type OriginMessage, payloadPart, wireError } from "../../link/internal.ts";
import type { HostLink } from "../host-link.ts";
import type { Hold } from "./hold.ts";

/** A call on a hold served here: whether its result carries byte segments, and the abort of its handler's context. */
export type ServedCall = {
	readonly kind: "served";
	readonly hold: Hold;
	readonly bytes: boolean;
	readonly abort: AbortController;
};

/** The reply that ends a call: its result or its error. */
export type Reply = Extract<OriginMessage, { readonly kind: "result" | "error" }>;

/** What a served call needs of its provider side: the link its result is encoded for, and where its reply goes. */
export type ServedSide = {
	readonly link: HostLink;
	answerCall(id: number, call: ServedCall, reply: Reply): void;
};

/**
 * Runs call `id` of `side` under `scope` (the link's context, marked when it is another host's old work) and hands its
 * result (absent when `null`) or error to `side.answerCall`. A result that cannot be encoded is sent as its error. Returns
 * the handler's settling.
 */
export function runServed(
	side: ServedSide,
	id: number,
	call: ServedCall,
	method: string,
	args: unknown,
	parent: TelemetryContext,
	scope: Context,
): Promise<unknown> {
	const context = withAbortSignal(call.abort.signal, scope);
	let running: Promise<unknown>;
	try {
		running = call.hold.call(method, args, parent, context);
	} catch (error) {
		running = Promise.reject(error);
	}
	running.then(
		(result) => {
			let reply: Reply;
			try {
				reply =
					result === null || result === undefined
						? { kind: "result", call: id }
						: resultMessage(side.link, id, result, call.bytes);
			} catch (error) {
				reply = { kind: "error", call: id, error: wireError(error) };
			}
			side.answerCall(id, call, reply);
		},
		(error: unknown) => side.answerCall(id, call, { kind: "error", call: id, error: wireError(error) }),
	);
	return running;
}

/**
 * A call's result message, its part deflated above the threshold when this host compresses; with byte segments when
 * its method's result schema has a `bytes()` leaf.
 */
function resultMessage(
	link: HostLink,
	id: number,
	result: unknown,
	bytes: boolean,
): Extract<OriginMessage, { readonly kind: "result" }> {
	const { json, segments } = payloadPart(result, bytes);
	const value = link.part(json, link.context);
	return { kind: "result", call: id, value, ...(segments === undefined ? {} : { segments }) };
}
