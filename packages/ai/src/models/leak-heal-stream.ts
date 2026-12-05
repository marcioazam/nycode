// Opt-in stream guard for open-weight gateways: replay-safe retry plus healing of leaked reasoning markup.

import type { AssistantMessage, AssistantMessageEvent, ThinkingContent } from "../types/messages.ts";
import type { Api, Model } from "../types/model-types.ts";
import type { ProviderEnv } from "../types/request-options.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { withReplaySafeStreamRetry } from "../utils/retry/stream-replay-retry.ts";
import { AssistantMessageEventStream } from "../utils/stream/event-stream.ts";
import { healLeakedReasoningText } from "../utils/text/leaked-thinking.ts";

// First-party APIs return reasoning in typed blocks and never leak <think>/DSML markup into text.
const FIRST_PARTY_PROVIDERS = new Set(["anthropic", "openai"]);

/**
 * Wrap `produce` with replay-safe pre-content retry and move leaked `<think>`/DSML markup out of the
 * final text, only when `NYCODE_LEAK_HEAL=1` and the provider is not first-party. Otherwise returns
 * `produce(0)` untouched.
 */
export function withLeakHeal(
	model: Model<Api>,
	env: ProviderEnv | undefined,
	signal: AbortSignal | undefined,
	produce: (attempt: number) => AssistantMessageEventStream,
): AssistantMessageEventStream {
	if (FIRST_PARTY_PROVIDERS.has(model.provider) || getProviderEnvValue("NYCODE_LEAK_HEAL", env) !== "1") {
		return produce(0);
	}
	const upstream = withReplaySafeStreamRetry(produce, { model, signal });
	const out = new AssistantMessageEventStream();
	void (async () => {
		for await (const event of upstream) out.push(healDoneEvent(event));
	})();
	return out;
}

function healDoneEvent(event: AssistantMessageEvent): AssistantMessageEvent {
	return event.type === "done" ? { ...event, message: healLeakedReasoning(event.message) } : event;
}

/** Move `<think>` blocks found in text content into thinking blocks placed before that text and strip DSML tags. */
export function healLeakedReasoning(message: AssistantMessage): AssistantMessage {
	let changed = false;
	const content = message.content.flatMap((block): AssistantMessage["content"] => {
		if (block.type !== "text") return [block];
		const healed = healLeakedReasoningText(block.text);
		if (healed.visibleText === block.text) return [block];
		changed = true;
		const thinking = healed.extractedThinking.map((text): ThinkingContent => ({ type: "thinking", thinking: text }));
		return [...thinking, { ...block, text: healed.visibleText }];
	});
	return changed ? { ...message, content } : message;
}
