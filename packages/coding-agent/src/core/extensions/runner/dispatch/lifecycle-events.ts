import type { AgentMessage } from "@nycode/agent-core";
import type { CacheWarmingAction } from "../../../prompt-cache/cache-warmer.ts";
import type {
	AgentBeforeSettleEvent,
	BoundaryContextPreview,
	BoundaryResult,
	CacheWarmingDecisionEvent,
	CacheWarmingDecisionEventResult,
	MessageEndEvent,
	MessageEndEventResult,
	SessionBeforeCompactResult,
	SessionBoundaryDraft,
	ToolResultEvent,
	ToolResultEventResult,
	TurnEndEvent,
} from "../../types.ts";
import type {
	BoundaryBaseEvent,
	BoundaryDispatchResult,
	RunnerEmitEvent,
	RunnerEmitResult,
	SessionBeforeEvent,
	SessionBeforeEventResult,
} from "./event-types.ts";
import { type DispatchHost, snapshotEventHandlers, toExtensionError } from "./handlers.ts";

function isSessionBeforeEvent(event: RunnerEmitEvent): event is SessionBeforeEvent {
	return (
		event.type === "session_before_switch" ||
		event.type === "session_before_fork" ||
		event.type === "session_before_compact" ||
		event.type === "session_before_tree"
	);
}

export async function emitBoundary(
	host: DispatchHost,
	baseEvent: BoundaryBaseEvent,
	buildContext: (entries: SessionBoundaryDraft[]) => BoundaryContextPreview | Promise<BoundaryContextPreview>,
): Promise<BoundaryDispatchResult> {
	const ctx = host.createContext();
	let entries: SessionBoundaryDraft[] = [];
	let shouldContinue = false;
	let context = await buildContext(entries);
	let valid = true;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, baseEvent.type)) {
		for (const handler of handlers) {
			const event = {
				...baseEvent,
				entries,
				continue: shouldContinue,
				context,
			} as TurnEndEvent | AgentBeforeSettleEvent;
			try {
				const handlerResult = (await handler(event, ctx)) as BoundaryResult | undefined;
				if (handlerResult?.entries !== undefined) entries = handlerResult.entries;
				if (handlerResult?.continue !== undefined) shouldContinue = handlerResult.continue;
			} catch (err) {
				host.emitError(toExtensionError(ext.path, baseEvent.type, err));
			}

			try {
				context = await buildContext(entries);
				valid = true;
			} catch (err) {
				valid = false;
				host.emitError(toExtensionError(ext.path, baseEvent.type, err, "Invalid boundary entries: "));
			}
		}
	}

	return valid
		? { entries, continue: shouldContinue, context, valid: true }
		: { entries: [], continue: false, context, valid: false };
}

export async function emit<TEvent extends RunnerEmitEvent>(
	host: DispatchHost,
	event: TEvent,
): Promise<RunnerEmitResult<TEvent>> {
	const ctx = host.createContext();
	let result: SessionBeforeEventResult | undefined;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, event.type)) {
		for (const handler of handlers) {
			try {
				const handlerResult = await handler(event, ctx);

				if (isSessionBeforeEvent(event) && handlerResult) {
					const next = handlerResult as SessionBeforeEventResult;
					if (next.cancel) {
						return next as RunnerEmitResult<TEvent>;
					}
					if (event.type === "session_before_compact") {
						const prev = (result as SessionBeforeCompactResult | undefined) ?? {};
						const compactNext = next as SessionBeforeCompactResult;
						const prevInstructions = prev.customInstructions?.trim();
						const nextInstructions = compactNext.customInstructions?.trim();
						const mergedInstructions =
							prevInstructions && nextInstructions
								? `${prevInstructions}\n\n${nextInstructions}`
								: nextInstructions || prevInstructions || undefined;
						result = {
							...prev,
							...compactNext,
							...(prev.compaction !== undefined || compactNext.compaction !== undefined
								? { compaction: compactNext.compaction ?? prev.compaction }
								: {}),
							...(mergedInstructions !== undefined ? { customInstructions: mergedInstructions } : {}),
						};
					} else {
						result = next;
					}
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, event.type, err));
			}
		}
	}

	return result as RunnerEmitResult<TEvent>;
}

/** Returns the event's own action unless a handler overrides it; the last override wins. */
export async function emitCacheWarmingDecision(
	host: DispatchHost,
	event: CacheWarmingDecisionEvent,
): Promise<CacheWarmingAction> {
	const ctx = host.createContext();
	let action = event.action;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, event.type)) {
		for (const handler of handlers) {
			try {
				const result = (await handler(event, ctx)) as CacheWarmingDecisionEventResult | undefined;
				if (result?.action !== undefined) action = result.action;
			} catch (err) {
				host.emitError(toExtensionError(ext.path, event.type, err));
			}
		}
	}

	return action;
}

export async function emitMessageEnd(host: DispatchHost, event: MessageEndEvent): Promise<AgentMessage | undefined> {
	const ctx = host.createContext();
	let currentMessage = event.message;
	let modified = false;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "message_end")) {
		for (const handler of handlers) {
			try {
				const currentEvent: MessageEndEvent = { ...event, message: currentMessage };
				const handlerResult = (await handler(currentEvent, ctx)) as MessageEndEventResult | undefined;
				if (!handlerResult?.message) continue;

				if (handlerResult.message.role !== currentMessage.role) {
					host.emitError({
						extensionPath: ext.path,
						event: "message_end",
						error: "message_end handlers must return a message with the same role",
					});
					continue;
				}

				currentMessage = handlerResult.message;
				modified = true;
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "message_end", err));
			}
		}
	}

	return modified ? currentMessage : undefined;
}

export async function emitToolResult(
	host: DispatchHost,
	event: ToolResultEvent,
): Promise<ToolResultEventResult | undefined> {
	const ctx = host.createContext();
	const currentEvent: ToolResultEvent = { ...event };
	let modified = false;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "tool_result")) {
		for (const handler of handlers) {
			try {
				const handlerResult = (await handler(currentEvent, ctx)) as ToolResultEventResult | undefined;
				if (!handlerResult) continue;

				if (handlerResult.content !== undefined) {
					currentEvent.content = handlerResult.content;
					// Structured content that is not replaced along with the content may no longer match it.
					if (handlerResult.structuredContent === undefined) delete currentEvent.structuredContent;
					modified = true;
				}
				if (handlerResult.details !== undefined) {
					currentEvent.details = handlerResult.details;
					modified = true;
				}
				if (handlerResult.structuredContent !== undefined) {
					currentEvent.structuredContent = handlerResult.structuredContent;
					modified = true;
				}
				if (handlerResult.isError !== undefined) {
					currentEvent.isError = handlerResult.isError;
					modified = true;
				}
				if (handlerResult.usage !== undefined) {
					currentEvent.usage = handlerResult.usage;
					modified = true;
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "tool_result", err));
			}
		}
	}

	if (!modified) {
		return undefined;
	}

	return {
		content: currentEvent.content,
		details: currentEvent.details,
		...(currentEvent.structuredContent === undefined ? {} : { structuredContent: currentEvent.structuredContent }),
		isError: currentEvent.isError,
		...(currentEvent.usage === undefined ? {} : { usage: currentEvent.usage }),
	};
}
