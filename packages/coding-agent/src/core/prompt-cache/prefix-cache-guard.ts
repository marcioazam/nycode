// A `context` handler that puts messages into the middle of the history which are not in the saved conversation
// (audit finding 20): the request prefix then differs from the last turn's, so the provider re-writes the prompt cache
// on every turn. Found by comparing what a handler returns with what it received; reported once per extension.
import type { AgentMessage } from "@nycode/agent-core";

const keyOf = (message: AgentMessage): string => `${message.role}:${message.timestamp}`;

/** The index of the first message the handler added before the last user message, or undefined when it added none. */
export function prefixInjection(
	received: readonly AgentMessage[],
	returned: readonly AgentMessage[],
): number | undefined {
	const known = new Set(received.map(keyOf));
	const lastUser = returned.findLastIndex((message) => message.role === "user");
	for (const [i, message] of returned.slice(0, Math.max(0, lastUser)).entries()) {
		if (!known.has(keyOf(message))) return i;
	}
	return undefined;
}

/** Remembers which extensions were already reported, so each is named once per session. */
export class CacheBustTracker {
	private readonly reported = new Set<string>();

	/** The warning for `extensionPath` when its handler injected into the prefix for the first time, else undefined. */
	check(
		extensionPath: string,
		received: readonly AgentMessage[],
		returned: readonly AgentMessage[],
	): string | undefined {
		const at = prefixInjection(received, returned);
		if (at === undefined || this.reported.has(extensionPath)) return undefined;
		this.reported.add(extensionPath);
		return `context handler added a message at position ${at}, before the latest user message, that is not in the saved conversation: the prompt prefix changes every turn and the provider re-writes its cache each time. Append context at the end, or save it as a message.`;
	}
}
