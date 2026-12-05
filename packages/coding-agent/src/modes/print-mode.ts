/**
 * Print mode (single-shot): Send prompts, output result, exit.
 *
 * Used for:
 * - `nycode -p "prompt"` - text output
 * - `nycode --mode json "prompt"` / `--output-format stream-json` - JSONL event stream
 * - `nycode -p --output-format json "prompt"` - single consolidated JSON result
 * - `nycode -p --json-schema <schema> "prompt"` - schema-validated structured output with bounded retries
 */

import { closeSync, constants, ftruncateSync, openSync, writeSync } from "node:fs";
import type { AssistantMessage, ImageContent } from "@nycode/ai";
import type { AgentSessionRuntime } from "../core/agent-session/agent-session-runtime.ts";
import type { PromptOptions } from "../core/agent-session/agent-session-types.ts";
import { goalExitCode, goalResultFromMessages } from "../core/goal/result.ts";
import { flushRawStdout, waitForRawStdoutBackpressure, writeRawStdout } from "../core/lifecycle/output-guard.ts";
import { createProcessShutdown } from "../core/lifecycle/process-shutdown.ts";
import { killTrackedDetachedChildren } from "../process/shell.ts";
import { headlessCommandContextActions } from "./command-context-actions.ts";
import { writeDiagnosticsToStderr } from "./diagnostics-stderr.ts";
import {
	buildPrintJsonResult,
	extractAssistantText,
	type OutputFormat,
	onHookLifecycleEvent,
	onSubagentTextDelta,
	toJsonEvent,
} from "./json-event.ts";
import {
	buildStructuredOutputInstruction,
	buildStructuredOutputRetryPrompt,
	extractJsonCandidate,
	findStructuredOutputToolPayload,
	preflightJsonSchema,
	resolveMaxStructuredOutputRetries,
	type SchemaValidationResult,
	STRUCTURED_OUTPUT_EXIT_CODE,
	validateAgainstJsonSchema,
} from "./structured-output.ts";

/**
 * Options for print mode.
 */
export interface PrintModeOptions {
	/** Output mode: "text" for final response only, "json" for all events */
	mode: "text" | "json";
	/** Explicit output format: "text" | "json" (single final JSON object) | "stream-json" (JSONL stream) */
	outputFormat?: OutputFormat | undefined;
	/** JSON Schema requiring validated structured output (retries up to MAX_STRUCTURED_OUTPUT_RETRIES, exit code 2 on exhaustion) */
	jsonSchema?: Record<string, unknown> | undefined;
	/** Forward subagent text deltas (`subagent_message_delta`) in `stream-json` mode */
	forwardSubagentText?: boolean | undefined;
	/** Emit hook lifecycle events (`hook_started` / `hook_response`) in `stream-json` mode */
	includeHookEvents?: boolean | undefined;
	/** Send prompts verbatim without `@file`, `/command`, `/skill`, or template expansion */
	verbatimPrompts?: boolean | undefined;
	/** Array of additional prompts to send after initialMessage */
	messages?: string[] | undefined;
	/** First message to send (may contain @file content unless verbatimPrompts is true) */
	initialMessage?: string | undefined;
	/** Images to attach to the initial message */
	initialImages?: ImageContent[] | undefined;
	/** `--output-last-message <file>`: write the final answer's text here; opened before the first turn. */
	outputLastMessage?: string | undefined;
}

/**
 * Open `path` for the final answer before any turn runs, refusing a symlink (`O_NOFOLLOW`) so it cannot be redirected.
 * Windows has no `O_NOFOLLOW`: there the symlink is followed.
 */
function openLastMessageFile(path: string): number {
	return openSync(path, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o644);
}

function resolveEffectiveFormat(options: PrintModeOptions): OutputFormat {
	if (options.outputFormat) return options.outputFormat;
	return options.mode === "json" ? "stream-json" : "text";
}

function getSessionId(session: AgentSessionRuntime["session"]): string | undefined {
	const sm = session.sessionManager as { getSessionId?: () => string; getHeader?: () => { id?: string } | undefined };
	return sm.getSessionId?.() ?? sm.getHeader?.()?.id;
}

function validateSessionStructuredOutput(
	schema: Record<string, unknown>,
	messages: ReadonlyArray<{
		role?: string;
		content?: unknown;
		toolName?: string;
		isError?: boolean;
		toolCallId?: string;
	}>,
	lastAssistant: AssistantMessage | undefined,
): SchemaValidationResult {
	const fromTool = findStructuredOutputToolPayload(schema, messages);
	if (fromTool) return fromTool;

	const text = extractAssistantText(lastAssistant);
	const extracted = extractJsonCandidate(text);
	if (extracted.kind === "missing") {
		return { kind: "error", errors: [extracted.reason], message: extracted.reason };
	}
	return validateAgainstJsonSchema(schema, extracted.value);
}

/**
 * Run in print (single-shot) mode.
 * Sends prompts to the agent and outputs the result.
 */
export async function runPrintMode(runtimeHost: AgentSessionRuntime, options: PrintModeOptions): Promise<number> {
	const {
		messages = [],
		initialMessage,
		initialImages,
		jsonSchema,
		forwardSubagentText,
		includeHookEvents,
		verbatimPrompts,
		outputLastMessage,
	} = options;
	const effectiveFormat = resolveEffectiveFormat(options);
	const isStreamJson = effectiveFormat === "stream-json";
	const isSingleJson = effectiveFormat === "json";
	const startTime = Date.now();

	let exitCode = 0;
	let lastMessageFd: number | undefined;
	let session = runtimeHost.session;
	let unsubscribe: (() => void) | undefined;
	let unsubscribeBackpressure: (() => void) | undefined;
	let unsubscribeSubagentText: (() => void) | undefined;
	let unsubscribeHookEvents: (() => void) | undefined;
	const signalCleanupHandlers: Array<() => void> = [];
	const prevForwardEnv = process.env.NYCODE_FORWARD_SUBAGENT_TEXT;

	// Callers share one bounded disposal; a repeated signal forces immediate exit.
	const shutdownController = createProcessShutdown(
		async () => {
			unsubscribe?.();
			unsubscribeBackpressure?.();
			unsubscribeSubagentText?.();
			unsubscribeHookEvents?.();
			await runtimeHost.dispose();
		},
		{
			complete: () => {},
			forceExit: (code) => {
				killTrackedDetachedChildren();
				process.exit(code);
			},
			exitOnInterruptDuringShutdown: true,
		},
	);

	const registerSignalHandlers = (): void => {
		const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
		const signalExitCodes: Record<string, number> = { SIGINT: 130, SIGHUP: 129, SIGTERM: 143 };

		for (const signal of signals) {
			const signalExitCode = signalExitCodes[signal] ?? 1;
			const handler = () => {
				killTrackedDetachedChildren();
				shutdownController.interrupt(signalExitCode);
			};
			process.on(signal, handler);
			signalCleanupHandlers.push(() => process.off(signal, handler));
		}
	};

	registerSignalHandlers();

	runtimeHost.setRebindSession(async () => {
		await rebindSession();
		writeDiagnosticsToStderr(runtimeHost.takeUnreportedDiagnostics());
	});

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;
		// Subscribe before binding so events emitted by session_start handlers (e.g. appended entries) reach the JSON output.
		unsubscribe?.();
		unsubscribeBackpressure?.();
		unsubscribe = session.subscribe((event) => {
			if (isStreamJson) {
				writeRawStdout(`${JSON.stringify(toJsonEvent(event))}\n`);
			}
		});
		unsubscribeBackpressure = isStreamJson
			? session.agent.subscribe(async () => {
					await waitForRawStdoutBackpressure();
				})
			: undefined;
		await session.bindExtensions({
			mode: isStreamJson ? "json" : "print",
			commandContextActions: headlessCommandContextActions(runtimeHost, () => session),
			onError: (err) => {
				console.error(`Extension error (${err.extensionPath}): ${err.error}`);
			},
		});
	};

	const sendPrompt = async (text: string, images?: ImageContent[]): Promise<void> => {
		if (verbatimPrompts) {
			const opts: PromptOptions = {
				...(images ? { images } : {}),
				expandPromptTemplates: false,
				verbatim: true,
			};
			await session.prompt(text, opts);
			return;
		}
		if (images !== undefined) {
			await session.prompt(text, { images });
		} else {
			await session.prompt(text);
		}
	};

	try {
		if (jsonSchema) {
			preflightJsonSchema(jsonSchema);
		}
		if (outputLastMessage !== undefined) {
			lastMessageFd = openLastMessageFile(outputLastMessage);
		}

		if (isStreamJson) {
			const header = session.sessionManager.getHeader();
			if (header) {
				writeRawStdout(`${JSON.stringify(header)}\n`);
			}
			if (forwardSubagentText) {
				process.env.NYCODE_FORWARD_SUBAGENT_TEXT = "1";
				unsubscribeSubagentText = onSubagentTextDelta((event) => {
					writeRawStdout(`${JSON.stringify(event)}\n`);
				});
			}
			if (includeHookEvents) {
				unsubscribeHookEvents = onHookLifecycleEvent((event) => {
					writeRawStdout(`${JSON.stringify(event)}\n`);
				});
			}
		}

		await rebindSession();
		const messagesAtStart = new Set<unknown>(session.state.messages);

		const schemaInstruction =
			jsonSchema && !verbatimPrompts ? buildStructuredOutputInstruction(jsonSchema) : undefined;
		const appendToInitial = Boolean(schemaInstruction && initialMessage && messages.length === 0);
		const appendToLastMsg = Boolean(schemaInstruction && messages.length > 0);

		if (initialMessage) {
			const promptText = appendToInitial ? `${initialMessage}\n\n${schemaInstruction}` : initialMessage;
			await sendPrompt(promptText, initialImages);
		}

		for (const [i, message] of messages.entries()) {
			const isLast = i === messages.length - 1;
			await sendPrompt(appendToLastMsg && isLast ? `${message}\n\n${schemaInstruction}` : message);
		}

		const getLastAssistant = (): AssistantMessage | undefined => {
			return session.state.messages.findLast((message) => message.role === "assistant") as
				| AssistantMessage
				| undefined;
		};

		let lastAssistant = getLastAssistant();
		let structuredOutput: unknown;
		let structuredOutputErrors: string[] | undefined;

		const hasFatalStop = (msg: AssistantMessage | undefined): boolean =>
			msg?.stopReason === "error" || msg?.stopReason === "aborted";

		if (jsonSchema && !hasFatalStop(lastAssistant)) {
			const maxRetries = resolveMaxStructuredOutputRetries();
			let validation = validateSessionStructuredOutput(jsonSchema, session.state.messages, lastAssistant);

			for (let attempt = 1; validation.kind === "error" && attempt <= maxRetries; attempt++) {
				const retryPrompt = buildStructuredOutputRetryPrompt(validation.message, attempt, maxRetries);
				await session.prompt(retryPrompt, { expandPromptTemplates: false });
				lastAssistant = getLastAssistant();
				if (hasFatalStop(lastAssistant)) break;
				validation = validateSessionStructuredOutput(jsonSchema, session.state.messages, lastAssistant);
			}

			if (!hasFatalStop(lastAssistant)) {
				if (validation.kind === "ok") {
					structuredOutput = validation.value;
				} else {
					structuredOutputErrors = validation.errors;
					console.error(`Structured output validation failed after ${maxRetries} retries:\n${validation.message}`);
					exitCode = STRUCTURED_OUTPUT_EXIT_CODE;
				}
			}
		}

		const durationMs = Date.now() - startTime;
		const sessionId = getSessionId(session);

		if (lastAssistant && (lastAssistant.stopReason === "error" || lastAssistant.stopReason === "aborted")) {
			console.error(lastAssistant.errorMessage || `Request ${lastAssistant.stopReason}`);
			exitCode = 1;
			if (isSingleJson) {
				const jsonResult = buildPrintJsonResult({
					messages: session.state.messages,
					subtype: "error",
					isError: true,
					sessionId,
					durationMs,
					terminalReason: lastAssistant.stopReason,
					resultText: lastAssistant.errorMessage || `Request ${lastAssistant.stopReason}`,
				});
				writeRawStdout(`${JSON.stringify(jsonResult)}\n`);
			}
		} else if (structuredOutputErrors) {
			if (isSingleJson || isStreamJson) {
				const jsonResult = buildPrintJsonResult({
					messages: session.state.messages,
					subtype: "error_max_structured_output_retries",
					isError: true,
					sessionId,
					durationMs,
					structuredOutputErrors,
					terminalReason: "error_max_structured_output_retries",
				});
				writeRawStdout(`${JSON.stringify(jsonResult)}\n`);
			}
		} else {
			if (lastAssistant?.stopReason === "length") {
				console.error("Response was truncated: the model reached its output token limit.");
				exitCode = 1;
			}
			if (lastMessageFd !== undefined && lastAssistant) {
				const lastText = lastAssistant.content
					.filter((content) => content.type === "text")
					.map((content) => `${content.text}\n`)
					.join("");
				ftruncateSync(lastMessageFd, 0);
				writeSync(lastMessageFd, lastText, 0);
			}

			if (effectiveFormat === "text") {
				if (structuredOutput !== undefined) {
					writeRawStdout(`${JSON.stringify(structuredOutput)}\n`);
				} else if (lastAssistant) {
					for (const content of lastAssistant.content) {
						if (content.type === "text") {
							writeRawStdout(`${content.text}\n`);
						}
					}
				}
			} else if (isSingleJson) {
				const jsonResult = buildPrintJsonResult({
					messages: session.state.messages,
					subtype: exitCode === 0 ? "success" : "error",
					isError: exitCode !== 0,
					sessionId,
					durationMs,
					structuredOutput,
					terminalReason: lastAssistant?.stopReason,
				});
				writeRawStdout(`${JSON.stringify(jsonResult)}\n`);
			} else if (isStreamJson && structuredOutput !== undefined) {
				const jsonResult = buildPrintJsonResult({
					messages: session.state.messages,
					subtype: exitCode === 0 ? "success" : "error",
					isError: exitCode !== 0,
					sessionId,
					durationMs,
					structuredOutput,
					terminalReason: lastAssistant?.stopReason,
				});
				writeRawStdout(`${JSON.stringify(jsonResult)}\n`);
			}
		}

		// `nycode -p "/goal ..."`: met 0, impossible 3, budget 6; only the goal messages this run produced count.
		const goalResult = goalResultFromMessages(session.state.messages.filter((m) => !messagesAtStart.has(m)));
		if (goalResult) {
			if (exitCode === 0) exitCode = goalExitCode(goalResult);
			if (isStreamJson) writeRawStdout(`${JSON.stringify({ type: "goal_result", ...goalResult })}\n`);
		}

		return exitCode;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(message);
		if (isSingleJson) {
			const jsonResult = buildPrintJsonResult({
				messages: session.state.messages,
				subtype: "error",
				isError: true,
				sessionId: getSessionId(session),
				durationMs: Date.now() - startTime,
				resultText: message,
				terminalReason: "error",
			});
			writeRawStdout(`${JSON.stringify(jsonResult)}\n`);
		}
		exitCode = 1;
		return exitCode;
	} finally {
		if (forwardSubagentText) {
			if (prevForwardEnv === undefined) delete process.env.NYCODE_FORWARD_SUBAGENT_TEXT;
			else process.env.NYCODE_FORWARD_SUBAGENT_TEXT = prevForwardEnv;
		}
		// The answer is already written: flush it first, so a dispose that hits the grace timeout and
		// force-exits cannot truncate it.
		await flushRawStdout();
		if (lastMessageFd !== undefined) closeSync(lastMessageFd);
		// Keep the signal handlers until disposal is done: without one, a signal would kill the
		// process mid-dispose (for example during a pending MCP token refresh).
		await shutdownController.shutdown(exitCode);
		for (const cleanup of signalCleanupHandlers) {
			cleanup();
		}
		await flushRawStdout();
	}
}
