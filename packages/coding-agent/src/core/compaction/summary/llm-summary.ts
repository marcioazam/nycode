/**
 * LLM summarization requests for compaction: the prompts, the single retried provider call and the 3-strike
 * recovery (length, empty answer, context overflow) around it.
 */

import type { AgentMessage, StreamFn, ThinkingLevel } from "@nycode/agent-core";
import {
	type Api,
	contentText,
	isContextOverflow,
	type Message,
	normalizeContext,
	type RetryCallbacks,
	type RetryPolicy,
	retryAssistantCall,
	uuidv7,
} from "@nycode/ai";
import type { AssistantMessage, Model, SimpleStreamOptions, TranscriptContext, Usage } from "@nycode/ai/compat";
import { completeSimple } from "@nycode/ai/compat";
import { convertToLlm } from "../../session/messages.ts";
import { combineUsage } from "../../session/usage-totals.ts";
import { sliceHead } from "../../tools/truncate.ts";
import { SUMMARIZATION_SYSTEM_PROMPT, serializeConversation } from "./summarization-input.ts";
import {
	extractSummaryCheckpoint,
	HISTORY_CHECKPOINT_HEADINGS,
	TURN_PREFIX_CHECKPOINT_HEADINGS,
} from "./summary-checkpoint.ts";

export const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages. Reference plans, specs, ADRs, commits, and diffs by path or SHA instead of duplicating their contents. Never include API keys, tokens, passwords, or secrets.`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages. Reference plans, specs, ADRs, commits, and diffs by path or SHA instead of duplicating their contents. Never include API keys, tokens, passwords, or secrets.`;

const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

const TURN_PREFIX_SUMMARIZATION_PROMPT = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`;

/** A summary request that overflowed the model's context window; callers may retry with less history. */
export class SummarizationOverflowError extends Error {}

/**
 * Returns an error message when a summarization response cannot safely be persisted.
 * A length stop contains partial text and must not become a session checkpoint.
 */
export function getSummarizationFailure(response: AssistantMessage, label: string): string | undefined {
	if (response.stopReason === "error") {
		return `${label} failed: ${response.errorMessage || "Unknown error"}`;
	}
	if (response.stopReason === "length") {
		return `${label} failed: generation hit the token cap and the summary is incomplete`;
	}
	return undefined;
}

/** What identifies a summary request to the provider; unset fields stay absent from the request. */
export interface SummaryRequestFields {
	signal?: AbortSignal | undefined;
	apiKey?: string | undefined;
	headers?: Record<string, string> | undefined;
	env?: Record<string, string> | undefined;
	sessionId?: string | undefined;
}

/**
 * Request options for a summary call: the caller's auth and routing, plus a reasoning level for models that
 * support it. Fields left undefined are omitted, so provider defaults are not overwritten with `undefined`.
 */
export function createSummarizationOptions(
	model: Model<Api>,
	fields: SummaryRequestFields,
	thinkingLevel: ThinkingLevel | undefined,
): SimpleStreamOptions {
	const options: SimpleStreamOptions = {
		...(fields.signal === undefined ? {} : { signal: fields.signal }),
		...(fields.apiKey === undefined ? {} : { apiKey: fields.apiKey }),
		...(fields.headers === undefined ? {} : { headers: fields.headers }),
		...(fields.env === undefined ? {} : { env: fields.env }),
		...(fields.sessionId === undefined ? {} : { sessionId: fields.sessionId }),
	};
	if (model.reasoning && thinkingLevel && thinkingLevel !== "off") {
		options.reasoning = thinkingLevel;
	}
	return options;
}

/**
 * Shared choke point for every compaction/branch-summary summarization call. Wraps the
 * single LLM call in {@link retryAssistantCall} so transient stream drops (e.g.
 * `terminated`, socket close) honor the configured retry policy instead of failing
 * the whole compaction on the first attempt. Deterministic errors and aborts return
 * immediately (see {@link retryAssistantCall}).
 */
export async function completeSummarization(
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions,
	streamFn?: StreamFn,
	retry?: RetryPolicy,
	callbacks?: RetryCallbacks,
): Promise<AssistantMessage> {
	// Avoid cache writes for one-off summaries. Reuse caller-supplied routing when available;
	// callers without a session ID, including branch summaries, receive a fresh routing ID.
	const requestOptions: SimpleStreamOptions = {
		...options,
		cacheRetention: "none",
		sessionId: options.sessionId ?? uuidv7(),
	};
	const produce = async (): Promise<AssistantMessage> =>
		streamFn
			? (await streamFn(model, context, requestOptions)).result()
			: completeSimple(model, context, requestOptions);
	return retryAssistantCall(produce, retry, requestOptions.signal, callbacks);
}

/**
 * Generate a summary of the conversation using the LLM.
 * If previousSummary is provided, uses the update prompt to merge.
 */
export async function generateSummary(
	currentMessages: AgentMessage[],
	model: Model<Api>,
	// Unused. Kept for existing callers; summaries use the model's output limit (#9512).
	_reserveTokens: number | undefined,
	apiKey: string | undefined,
	headers?: Record<string, string>,
	signal?: AbortSignal,
	customInstructions?: string,
	previousSummary?: string,
	thinkingLevel?: ThinkingLevel,
	streamFn?: StreamFn,
	env?: Record<string, string>,
	retry?: RetryPolicy,
	callbacks?: RetryCallbacks,
	sessionId?: string,
): Promise<string> {
	return (
		await generateSummaryWithUsage(
			currentMessages,
			model,
			_reserveTokens,
			apiKey,
			headers,
			signal,
			customInstructions,
			previousSummary,
			thinkingLevel,
			streamFn,
			env,
			retry,
			callbacks,
			sessionId,
		)
	).text;
}

/** Build the provider context for a standalone summary request. */
function buildSummarizationContext(promptText: string): TranscriptContext {
	return normalizeContext({
		systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: [{ type: "text", text: promptText }],
				timestamp: Date.now(),
			},
		],
	});
}

export interface SummarizationRecoveryOptions {
	/** Enable 3-strike recovery on length/empty/413 overflow. Defaults to true when `retry?.enabled` is true. */
	enabled?: boolean;
	/** Maximum total summarization attempts (default 3). */
	maxAttempts?: number;
}

const MAX_RECOVERY_OUTPUT_TOKENS = 24_576;
const DEFAULT_TOOL_RESULT_CHARS = 2000;
const RECOVERY_DIRECTIVE_STRIKE_2 =
	"Output ONLY the structured markdown summary immediately; keep thinking minimal and be concise.";
const RECOVERY_DIRECTIVE_STRIKE_3 =
	"CRITICAL: Output ONLY an ultra-concise structured markdown summary (under 800 tokens) covering only goal, current state, modified files, and next steps. Keep thinking minimal.";

function truncateLlmToolResults(messages: Message[], maxChars: number): Message[] {
	if (maxChars >= DEFAULT_TOOL_RESULT_CHARS) return messages;
	return messages.map((msg) => {
		if (msg.role !== "toolResult") return msg;
		const text = contentText(msg.content, "");
		if (text.length <= maxChars) return msg;
		const head = sliceHead(text, maxChars);
		return {
			...msg,
			content: [{ type: "text", text: `${head}\n\n[... ${text.length - head.length} chars omitted]` }],
		};
	});
}

/** Output cap for the retry after a length stop or an empty answer: 1.5x the cap in force, never lowered. */
function raisedOutputCap(currentCap: number): number {
	return Math.max(currentCap, Math.min(Math.floor(currentCap * 1.5), MAX_RECOVERY_OUTPUT_TOKENS));
}

interface SummarizationRun {
	messages: AgentMessage[];
	model: Model<Api>;
	label: string;
	buildPrompt: (conversationText: string, directive?: string) => string;
	completionOptions: SimpleStreamOptions;
	streamFn?: StreamFn | undefined;
	retry?: RetryPolicy | undefined;
	callbacks?: RetryCallbacks | undefined;
	recovery?: SummarizationRecoveryOptions | undefined;
	/** Headings the summary must start at; a conversational preamble before the first one is dropped. */
	checkpointHeadings: readonly string[];
}

async function runSummarizationWithRecovery(params: SummarizationRun): Promise<{ text: string; usage: Usage }> {
	const recoveryEnabled = params.recovery?.enabled ?? Boolean(params.retry?.enabled && params.retry.maxRetries > 0);
	const maxAttempts = recoveryEnabled ? Math.max(1, params.recovery?.maxAttempts ?? 3) : 1;

	let workingMessages = params.messages;
	let toolResultMaxChars = DEFAULT_TOOL_RESULT_CHARS;
	let maxTokensOverride = params.completionOptions.maxTokens;
	let directive: string | undefined;
	let totalUsage: Usage | undefined;
	let lastFailure: string | undefined;

	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		const llmMessages = truncateLlmToolResults(convertToLlm(workingMessages), toolResultMaxChars);
		const conversationText = serializeConversation(llmMessages);
		const promptText = params.buildPrompt(conversationText, directive);
		const attemptOptions: SimpleStreamOptions =
			maxTokensOverride !== undefined
				? { ...params.completionOptions, maxTokens: maxTokensOverride }
				: params.completionOptions;

		let response: AssistantMessage;
		try {
			response = await completeSummarization(
				params.model,
				buildSummarizationContext(promptText),
				attemptOptions,
				params.streamFn,
				params.retry,
				params.callbacks,
			);
		} catch (retryErr) {
			if (lastFailure && !params.completionOptions.signal?.aborted) {
				throw new Error(lastFailure);
			}
			throw retryErr;
		}
		totalUsage = totalUsage ? combineUsage(totalUsage, response.usage) : response.usage;

		if (params.completionOptions.signal?.aborted || response.stopReason === "aborted") {
			throw new Error(`${params.label} aborted`);
		}
		if (response.content.some((block) => block.type === "toolCall")) {
			throw new Error(`${params.label} attempted to call a tool`);
		}

		// 413 / prompt overflow recovery: drop oldest 25% of messages and halve tool result cap.
		if (
			response.stopReason === "error" &&
			attempt < maxAttempts &&
			isContextOverflow(response, params.model.contextWindow)
		) {
			lastFailure = getSummarizationFailure(response, params.label);
			if (workingMessages.length > 1) {
				const dropCount = Math.max(1, Math.floor(workingMessages.length * 0.25));
				workingMessages = workingMessages.slice(dropCount);
			}
			toolResultMaxChars = Math.max(250, Math.floor(toolResultMaxChars / 2));
			continue;
		}

		const failure = getSummarizationFailure(response, params.label);
		const textContent = contentText(response.content);
		const isEmpty = !failure && textContent.trim().length === 0;
		const isLength = response.stopReason === "length";

		if ((isLength || isEmpty) && attempt < maxAttempts) {
			lastFailure = failure ?? `${params.label} failed: empty summary response`;
			maxTokensOverride = raisedOutputCap(maxTokensOverride ?? params.model.maxTokens);
			directive = attempt + 1 >= maxAttempts ? RECOVERY_DIRECTIVE_STRIKE_3 : RECOVERY_DIRECTIVE_STRIKE_2;
			continue;
		}

		if (failure) {
			const message =
				lastFailure && response.errorMessage?.includes("No more faux responses") ? lastFailure : failure;
			// An overflow the in-loop recovery could not absorb goes to summary-recovery, which trims history and retries.
			throw isContextOverflow(response, params.model.contextWindow)
				? new SummarizationOverflowError(message)
				: new Error(message);
		}
		if (isEmpty) {
			throw new Error(`${params.label} failed: empty summary response`);
		}

		return { text: extractSummaryCheckpoint(textContent, params.checkpointHeadings), usage: totalUsage };
	}

	throw new Error(`${params.label} failed after ${maxAttempts} attempts`);
}

/** Generate or update a conversation summary and return its provider usage. */
export async function generateSummaryWithUsage(
	currentMessages: AgentMessage[],
	model: Model<Api>,
	// Unused. Kept for existing callers; summaries use the model's output limit (#9512).
	_reserveTokens: number | undefined,
	apiKey: string | undefined,
	headers?: Record<string, string>,
	signal?: AbortSignal,
	customInstructions?: string,
	previousSummary?: string,
	thinkingLevel?: ThinkingLevel,
	streamFn?: StreamFn,
	env?: Record<string, string>,
	retry?: RetryPolicy,
	callbacks?: RetryCallbacks,
	sessionId?: string,
	recovery?: SummarizationRecoveryOptions,
): Promise<{ text: string; usage: Usage }> {
	// Use update prompt if we have a previous summary, otherwise initial prompt
	let basePrompt = previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
	if (customInstructions) {
		basePrompt = `${basePrompt}\n\nAdditional focus: ${customInstructions}`;
	}

	const completionOptions = createSummarizationOptions(
		model,
		{ signal, apiKey, headers, env, sessionId },
		thinkingLevel,
	);
	return runSummarizationWithRecovery({
		messages: currentMessages,
		model,
		label: "Summarization",
		buildPrompt: (conversationText, directive) => {
			let promptText = `<conversation>\n${conversationText}\n</conversation>\n\n`;
			if (previousSummary) {
				promptText += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
			}
			promptText += basePrompt;
			if (directive) {
				promptText += `\n\n${directive}`;
			}
			return promptText;
		},
		completionOptions,
		streamFn,
		retry,
		callbacks,
		recovery,
		checkpointHeadings: HISTORY_CHECKPOINT_HEADINGS,
	});
}

/**
 * Generate a summary for a turn prefix (when splitting a turn).
 */
export async function generateTurnPrefixSummary(
	messages: AgentMessage[],
	model: Model<Api>,
	apiKey: string | undefined,
	headers?: Record<string, string>,
	env?: Record<string, string>,
	signal?: AbortSignal,
	thinkingLevel?: ThinkingLevel,
	streamFn?: StreamFn,
	retry?: RetryPolicy,
	callbacks?: RetryCallbacks,
	sessionId?: string,
	customInstructions?: string,
	recovery?: SummarizationRecoveryOptions,
): Promise<{ text: string; usage: Usage }> {
	const completionOptions = createSummarizationOptions(
		model,
		{ signal, apiKey, headers, env, sessionId },
		thinkingLevel,
	);
	return runSummarizationWithRecovery({
		messages,
		model,
		label: "Turn prefix summarization",
		buildPrompt: (conversationText, directive) => {
			let promptText = `# Conversation\n${conversationText}\n\n# Instructions\n${TURN_PREFIX_SUMMARIZATION_PROMPT}`;
			if (customInstructions) {
				promptText = `${promptText}\n\nAdditional focus: ${customInstructions}`;
			}
			if (directive) {
				promptText = `${promptText}\n\n${directive}`;
			}
			return promptText;
		},
		completionOptions,
		streamFn,
		retry,
		callbacks,
		recovery,
		checkpointHeadings: TURN_PREFIX_CHECKPOINT_HEADINGS,
	});
}
