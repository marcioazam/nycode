import { type AgentMessage, filterProviderReplayMessages } from "@nycode/agent-core";
import {
	type Api,
	type AssistantMessage,
	type Context,
	getCurrentTools,
	type ImageContent,
	type Model,
	type ModelsApiStreamOptions,
	normalizeContext,
} from "@nycode/ai";
import type { ModelRegistry } from "../../models/model-registry.ts";
import { convertToLlm } from "../../session/messages.ts";

/** Whether `messages` begins with a persisted leading `system` transcript message whose prefix can be reused warm. */
export function hasWarmSessionPrefix(messages: readonly { role?: string }[]): boolean {
	return messages.length > 0 && messages[0]?.role === "system";
}

export interface BuildWarmEphemeralRequestOptions {
	sessionMessages: AgentMessage[];
	promptText: string;
	promptImages?: ImageContent[];
	signal?: AbortSignal;
	sessionId?: string;
}

export interface WarmEphemeralRequest {
	context: Context;
	options: ModelsApiStreamOptions<Api>;
}

/**
 * Build an ephemeral side-turn request that preserves the active session's cached prefix
 * (`system` + `toolsAdded` + conversation messages) without mutating session history or
 * server-side continuation threads (`disableContinuation: true`).
 */
export function buildWarmEphemeralRequest(input: BuildWarmEphemeralRequestOptions): WarmEphemeralRequest {
	const replayMessages = filterProviderReplayMessages(convertToLlm(input.sessionMessages));
	const hasTools = getCurrentTools(replayMessages).length > 0;
	const userContent = [{ type: "text" as const, text: input.promptText }, ...(input.promptImages ?? [])];
	const context = normalizeContext({
		messages: [
			...replayMessages,
			{
				role: "user",
				content: userContent,
				timestamp: Date.now(),
			},
		],
	});
	const options: ModelsApiStreamOptions<Api> = {
		disableContinuation: true,
		...(input.signal ? { signal: input.signal } : {}),
		...(input.sessionId ? { sessionId: input.sessionId } : {}),
		...(hasTools ? { toolChoice: "none" as const } : {}),
	};
	return { context, options };
}

export interface RunEphemeralTurnOptions extends BuildWarmEphemeralRequestOptions {
	model: Model<Api>;
	modelRegistry: Pick<ModelRegistry, "complete">;
}

/** Execute a one-shot ephemeral turn reusing the live session's warm prompt cache prefix. */
export async function runEphemeralTurn(input: RunEphemeralTurnOptions): Promise<AssistantMessage> {
	const { context, options } = buildWarmEphemeralRequest(input);
	return input.modelRegistry.complete(input.model, context, options);
}
