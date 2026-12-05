import type { AgentMessage } from "@nycode/agent-core";
import { getCurrentSystemMessage, type ProviderHeaders } from "@nycode/ai";
import type { CacheBustTracker } from "../../../prompt-cache/prefix-cache-guard.ts";
import {
	type BuildSystemPromptOptions,
	buildSystemPrompt,
	normalizeBuildSystemPromptOptions,
} from "../../../prompts/system-prompt.ts";
import type {
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	BeforeProviderHeadersEvent,
	BeforeProviderRequestEvent,
	ContextEvent,
	ContextEventResult,
	ContextWithSystemEvent,
	ExtensionContext,
} from "../../types.ts";
import type { BeforeAgentStartCombinedResult, BeforeAgentStartTrigger } from "./event-types.ts";
import { type DispatchHost, snapshotEventHandlers, toExtensionError } from "./handlers.ts";

function sameMessages(left: AgentMessage[], right: AgentMessage[]): boolean {
	return left.length === right.length && left.every((message, index) => message === right[index]);
}

/**
 * Re-attach the prompt and tool state after a `context` handler. Handlers only see the
 * conversation; the system messages belong to Nycode. An unchanged conversation keeps every
 * system message in place, so models with mid-conversation support keep their cached
 * prefix. A changed one gets the replayed prompt sections and tool declarations as one
 * leading system message, so pruning, windowing, or slicing from a compaction summary
 * cannot drop them.
 */
function restoreSystemMessages(
	current: AgentMessage[],
	visible: AgentMessage[],
	returned: AgentMessage[],
): AgentMessage[] {
	if (sameMessages(returned, visible)) return current;
	const head = getCurrentSystemMessage(current);
	return head ? [head, ...returned] : returned;
}

/**
 * Run the request-time transforms in two phases. `context` handlers see the conversation
 * only and Nycode restores the prompt and tool state after each; `context_with_system`
 * handlers then see the full transcript and their output is used as returned.
 */
export async function emitContext(
	host: DispatchHost,
	cacheBust: CacheBustTracker,
	messages: AgentMessage[],
): Promise<AgentMessage[]> {
	const ctx = host.createContext();
	let currentMessages = structuredClone(messages);

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "context")) {
		for (const handler of handlers) {
			try {
				const visibleMessages = currentMessages.filter((message) => message.role !== "system");
				const visibleSnapshot = visibleMessages.slice();
				const event: ContextEvent = { type: "context", messages: visibleMessages };
				const handlerResult = (await handler(event, ctx)) as ContextEventResult | undefined;

				// Handlers may return a new list or edit event.messages in place.
				const returned =
					handlerResult?.messages ??
					(sameMessages(visibleMessages, visibleSnapshot) ? undefined : visibleMessages);
				if (!returned) continue;
				const bust = cacheBust.check(ext.path, visibleSnapshot, returned);
				if (bust) host.emitError({ extensionPath: ext.path, event: "context", error: bust });
				currentMessages = restoreSystemMessages(currentMessages, visibleSnapshot, returned);
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "context", err));
			}
		}
	}

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "context_with_system")) {
		for (const handler of handlers) {
			try {
				const hadLeadingSystemMessage = currentMessages[0]?.role === "system";
				const event: ContextWithSystemEvent = { type: "context_with_system", messages: currentMessages };
				const handlerResult = (await handler(event, ctx)) as ContextEventResult | undefined;
				currentMessages = handlerResult?.messages ?? currentMessages;
				// Providers read the prompt and initial tools from the leading system message.
				// Losing it is never intended; report it but honor the handler's output.
				if (hadLeadingSystemMessage && currentMessages[0]?.role !== "system") {
					host.emitError({
						extensionPath: ext.path,
						event: "context_with_system",
						error: "Handler removed the leading system message; the request has no prompt or initial tool declarations. Keep it at index 0 or replace a dropped prefix with getCurrentSystemMessage().",
					});
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "context_with_system", err));
			}
		}
	}

	return currentMessages;
}

export async function emitBeforeProviderRequest(host: DispatchHost, payload: unknown): Promise<unknown> {
	const ctx = host.createContext();
	let currentPayload = payload;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "before_provider_request")) {
		for (const handler of handlers) {
			try {
				const event: BeforeProviderRequestEvent = {
					type: "before_provider_request",
					payload: currentPayload,
				};
				const handlerResult = await handler(event, ctx);
				if (handlerResult !== undefined) {
					currentPayload = handlerResult;
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "before_provider_request", err));
			}
		}
	}

	return currentPayload;
}

export async function emitBeforeProviderHeaders(
	host: DispatchHost,
	headers: ProviderHeaders,
): Promise<ProviderHeaders> {
	const ctx = host.createContext();

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "before_provider_headers")) {
		for (const handler of handlers) {
			try {
				// Handlers mutate `headers` in place; the return value is ignored.
				const event: BeforeProviderHeadersEvent = {
					type: "before_provider_headers",
					headers,
				};
				await handler(event, ctx);
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "before_provider_headers", err));
			}
		}
	}

	return headers;
}

export async function emitBeforeAgentStart(
	host: DispatchHost,
	trigger: BeforeAgentStartTrigger,
	systemPromptOptions: BuildSystemPromptOptions,
): Promise<BeforeAgentStartCombinedResult> {
	const currentOptions = normalizeBuildSystemPromptOptions(systemPromptOptions);
	const renderCurrentSystemPrompt = (): string => buildSystemPrompt(currentOptions);
	// Property descriptors keep the guarded getters of createContext() lazy; a spread would freeze them.
	const ctx = Object.defineProperties({}, Object.getOwnPropertyDescriptors(host.createContext())) as ExtensionContext;
	ctx.getSystemPrompt = () => {
		host.assertActive();
		return renderCurrentSystemPrompt();
	};
	const messages: NonNullable<BeforeAgentStartEventResult["message"]>[] = [];

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "before_agent_start")) {
		for (const handler of handlers) {
			try {
				const event: BeforeAgentStartEvent = {
					...trigger,
					type: "before_agent_start",
					get systemPrompt() {
						return renderCurrentSystemPrompt();
					},
					systemPromptOptions: currentOptions,
				};
				const handlerResult = await handler(event, ctx);

				if (handlerResult) {
					const result = handlerResult as BeforeAgentStartEventResult;
					if (result.message) messages.push(result.message);
					if (result.systemPrompt !== undefined) {
						currentOptions.forceSystemPrompt = result.systemPrompt;
					}
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "before_agent_start", err));
			}
		}
	}

	return { messages, systemPromptOptions: currentOptions };
}
