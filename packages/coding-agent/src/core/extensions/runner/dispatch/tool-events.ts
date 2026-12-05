import { guardFailOpen } from "../../../permissions/guard/fail-open.ts";
import { dispatchTieredToolCall, hasCustomTiers } from "../../isolation/tiers.ts";
import type { ToolCallEvent, ToolCallEventResult, UserBashEvent, UserBashEventResult } from "../../types.ts";
import { type DispatchHost, snapshotEventHandlers, toExtensionError } from "./handlers.ts";

/** What the `tool_call` watchdog reads from the runner when it is called. */
export interface ToolCallWatchdog {
	timeoutMs: number;
	/** The watchdog clock pauses while an interactive prompt is open. */
	isUIPromptOpen(): boolean;
}

function isUserBashEventResult(value: unknown): value is UserBashEventResult {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Record<string, unknown>;
	const hasOperations = candidate.operations !== undefined;
	const hasResult = candidate.result !== undefined;
	if (hasOperations === hasResult) return false;

	if (hasOperations) {
		const operations = candidate.operations;
		if (typeof operations !== "object" || operations === null) return false;
		return typeof (operations as Record<string, unknown>).exec === "function";
	}

	const result = candidate.result;
	if (typeof result !== "object" || result === null) return false;
	const resultRecord = result as Record<string, unknown>;
	return (
		typeof resultRecord.output === "string" &&
		"exitCode" in resultRecord &&
		(resultRecord.exitCode === undefined || typeof resultRecord.exitCode === "number") &&
		typeof resultRecord.cancelled === "boolean" &&
		typeof resultRecord.truncated === "boolean" &&
		(resultRecord.fullOutputPath === undefined || typeof resultRecord.fullOutputPath === "string") &&
		(resultRecord.fullOutputError === undefined || typeof resultRecord.fullOutputError === "string")
	);
}

function awaitToolCallHandlerWithTimeout<T>(
	watchdog: ToolCallWatchdog,
	promise: Promise<T>,
	extensionPath: string,
): Promise<{ timedOut: false; value: T } | { timedOut: true; message: string }> {
	const timeoutMs = watchdog.timeoutMs;
	if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
		return promise.then((value) => ({ timedOut: false as const, value }));
	}

	return new Promise((resolve, reject) => {
		let settled = false;
		let activeNonUiMs = 0;
		let lastTick = Date.now();
		const sliceMs = Math.max(10, Math.min(100, Math.floor(timeoutMs / 4)));

		const timer = setInterval(() => {
			const now = Date.now();
			// Pause non-UI watchdog clock while an interactive UI prompt/confirm dialog is open.
			if (!watchdog.isUIPromptOpen()) {
				activeNonUiMs += Math.max(0, now - lastTick);
			}
			lastTick = now;
			if (activeNonUiMs >= timeoutMs && !settled) {
				settled = true;
				clearInterval(timer);
				resolve({
					timedOut: true,
					message: `Extension "${extensionPath}" tool_call handler timed out after ${timeoutMs}ms`,
				});
			}
		}, sliceMs);
		timer.unref?.();

		promise.then(
			(value) => {
				if (settled) return;
				settled = true;
				clearInterval(timer);
				resolve({ timedOut: false, value });
			},
			(err) => {
				if (settled) return;
				settled = true;
				clearInterval(timer);
				reject(err);
			},
		);
	});
}

/** Fails closed: a handler that throws or times out blocks the call unless `NYCODE_GUARD_FAIL_OPEN=1`. */
export async function emitToolCall(
	host: DispatchHost,
	watchdog: ToolCallWatchdog,
	event: ToolCallEvent,
): Promise<ToolCallEventResult | undefined> {
	const ctx = host.createContext();
	if (hasCustomTiers(host.extensions)) {
		return dispatchTieredToolCall(host.extensions, event, ctx);
	}
	let result: ToolCallEventResult | undefined;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "tool_call")) {
		for (const handler of handlers) {
			try {
				const outcome = await awaitToolCallHandlerWithTimeout(
					watchdog,
					Promise.resolve(handler(event, ctx)),
					ext.path,
				);
				if (outcome.timedOut) {
					host.emitError({ extensionPath: ext.path, event: "tool_call", error: outcome.message });
					if (guardFailOpen()) continue;
					return { block: true, reason: `${outcome.message}; call denied` };
				}
				const handlerResult = outcome.value;
				if (handlerResult) {
					result = handlerResult as ToolCallEventResult;
					if (result.block) {
						return result;
					}
				}
			} catch (err) {
				const failure = toExtensionError(ext.path, "tool_call", err);
				host.emitError(failure);
				if (guardFailOpen()) continue;
				return {
					block: true,
					reason: `Extension "${ext.path}" tool_call handler failed (${failure.error}); call denied`,
				};
			}
		}
	}

	return result;
}

export async function emitUserBash(host: DispatchHost, event: UserBashEvent): Promise<UserBashEventResult | undefined> {
	const ctx = host.createContext();

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "user_bash")) {
		for (const handler of handlers) {
			try {
				const handlerResult = await handler(event, ctx);
				if (handlerResult === undefined) continue;
				if (!isUserBashEventResult(handlerResult)) {
					throw new Error(
						"Invalid user_bash handler result: return undefined for local execution or exactly one valid { operations } or { result } object",
					);
				}
				return handlerResult;
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "user_bash", err));
				throw err;
			}
		}
	}

	return undefined;
}
