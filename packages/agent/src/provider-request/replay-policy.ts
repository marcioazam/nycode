import type { AssistantMessage, Message, ToolResultMessage } from "@nycode/ai";

/**
 * Model-facing text of a tool call the provider stream ended before it could run.
 * Any raw provider error details remain in the persisted session for diagnostics/UI.
 */
export const PROVIDER_ERROR_NOT_EXECUTED_TEXT =
	"Tool call was not executed because the provider stream ended with an error before the tool could run.";

const REFUSAL_STOP_REASONS: ReadonlySet<string> = new Set([
	"refusal",
	"sensitive",
	"content_filter",
	"SAFETY",
	"PROHIBITED_CONTENT",
	"SPII",
]);

/** Detects API-level provider refusals that are terminal errors, not dialogue to replay. */
export function isProviderRefusalMessage(message: AssistantMessage): boolean {
	if (message.stopReason !== "error") return false;
	return message.rawStopReason !== undefined && REFUSAL_STOP_REASONS.has(message.rawStopReason);
}

/**
 * Detects synthetic placeholder tool results persisted when an assistant turn ended on a provider
 * error (`__synthetic: true`, `source: "assistant_stop_error"`).
 */
function isProviderErrorPlaceholder(message: ToolResultMessage): boolean {
	const details = message.details;
	// Persisted transcript data of no declared shape: `in` narrows it without a cast.
	if (!details || typeof details !== "object") return false;
	return (
		"__synthetic" in details &&
		details.__synthetic === true &&
		"source" in details &&
		details.source === "assistant_stop_error"
	);
}

/**
 * Provider replay form of one converted message, or `undefined` when omitted from replay.
 * API-level refusals are dropped, and synthetic provider-error tool placeholders have raw
 * classifier/refusal explanations replaced so they do not poison subsequent turns.
 */
export function toProviderReplayMessage(message: Message): Message | undefined {
	if (message.role === "assistant") return isProviderRefusalMessage(message) ? undefined : message;
	if (message.role !== "toolResult" || !isProviderErrorPlaceholder(message)) return message;
	return { ...message, content: [{ type: "text", text: PROVIDER_ERROR_NOT_EXECUTED_TEXT }] };
}

/** Filters and sanitizes converted messages before provider replay. */
export function filterProviderReplayMessages(messages: readonly Message[]): Message[] {
	const replayed: Message[] = [];
	for (const message of messages) {
		const replay = toProviderReplayMessage(message);
		if (replay) replayed.push(replay);
	}
	return replayed;
}
