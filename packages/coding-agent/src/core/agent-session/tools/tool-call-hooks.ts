/**
 * Tool-call hooks installed once on the Agent: budget and turn limits, the permission gate, `tool_call` and
 * `tool_result` extension handlers, result caps and image normalization, plus nested `ctx.executeTool()` calls.
 */

import {
	type AfterToolCallContext,
	type AfterToolCallResult,
	type AgentToolCallOutcome,
	type BeforeToolCallContext,
	type BeforeToolCallResult,
	runToolCall,
} from "@nycode/agent-core";
import { validateToolArguments } from "@nycode/ai";
import { normalizeToolResultImages } from "../../../image/tool-result-images.ts";
import type { ExecuteToolOptions } from "../../extensions/index.ts";
import { gateToolCall } from "../../permissions/gate.ts";
import { withTimeoutHint } from "../../tools/shell/bash-timeout.ts";
import { capToolResultContent } from "../../tools/tool-result-cap.ts";
import type { SessionState } from "../state/session-state.ts";
import { NestedToolCallRunner } from "../turn/nested-tool-calls.ts";

export class ToolCallHooks {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Install tool hooks once on the Agent instance.
	 *
	 * The callbacks read `this.#s.extensionRunner` at execution time, so extension reload swaps in the
	 * new runner without reinstalling hooks. Extension-specific tool wrappers are still used to adapt
	 * registered tool execution to the extension context. Tool call and tool result interception now
	 * happens here instead of in wrappers.
	 */
	installAgentToolHooks(): void {
		this.#s.agent.beforeToolCall = (context) => this.beforeToolCall(context);
		this.#s.agent.afterToolCall = (context) => this.afterToolCall(context);
	}

	/** `tool_call` handlers. `parentToolCallId` is set for calls another tool made. */
	async beforeToolCall(
		{ toolCall, args }: BeforeToolCallContext,
		parentToolCallId?: string,
	): Promise<BeforeToolCallResult | undefined> {
		const afterMaxTurns = this.#s.maxTurnsSummary?.guard();
		if (afterMaxTurns) return afterMaxTurns;
		const budgetError = this.#s.run.checkBudgetLimit();
		if (budgetError) {
			this.#s.runLimitExceeded = budgetError;
			return { block: true, reason: budgetError };
		}
		if (!parentToolCallId) {
			this.#s.sessionManager.flush();
		}
		const runner = this.#s.extensionRunner;
		// nycode: K11 native permission engine (permissions.engine) decides the call before the extension handlers
		const annotations = this.#s.toolDefinitions.get(toolCall.name)?.definition.annotations;
		const gated = await gateToolCall(toolCall.name, args, {
			runner,
			...(annotations === undefined ? {} : { annotations }),
			sessionApprovals: this.#s.sessionApprovals,
		});
		if (gated) return gated;
		if (!runner.hasHandlers("tool_call")) {
			return undefined;
		}

		try {
			const before = JSON.stringify(args);
			const result = await runner.emitToolCall({
				type: "tool_call",
				toolName: toolCall.name,
				toolCallId: toolCall.id,
				...(parentToolCallId ? { parentToolCallId } : {}),
				input: args as Record<string, unknown>,
			});
			if (result?.block || JSON.stringify(args) === before) return result;
			// A handler rewrote the input (a PreToolUse updatedInput): what runs must still pass the schema and the gate.
			return (
				this.recheckRewrittenToolCall(toolCall, args) ??
				(await gateToolCall(toolCall.name, args, {
					runner,
					...(annotations === undefined ? {} : { annotations }),
					sessionApprovals: this.#s.sessionApprovals,
				})) ??
				result
			);
		} catch (err) {
			if (err instanceof Error) {
				throw err;
			}
			throw new Error(`Extension failed, blocking execution: ${String(err)}`);
		}
	}

	/** A block when rewritten arguments no longer match the tool's schema. */
	recheckRewrittenToolCall(
		toolCall: BeforeToolCallContext["toolCall"],
		args: unknown,
	): BeforeToolCallResult | undefined {
		const tool = this.#s.agent.state.tools.find((candidate) => candidate.name === toolCall.name);
		if (!tool) return undefined;
		try {
			validateToolArguments(tool, { ...toolCall, arguments: args as typeof toolCall.arguments });
			return undefined;
		} catch (error) {
			return { block: true, reason: `Rewritten tool input is invalid: ${(error as Error).message}` };
		}
	}

	/** `tool_result` handlers and image normalization. `parentToolCallId` is set for calls another tool made. */
	async afterToolCall(
		{ toolCall, args, result, isError }: AfterToolCallContext,
		parentToolCallId?: string,
	): Promise<AfterToolCallResult | undefined> {
		const runner = this.#s.extensionRunner;
		const hookResult = runner.hasHandlers("tool_result")
			? await runner.emitToolResult({
					type: "tool_result",
					toolName: toolCall.name,
					toolCallId: toolCall.id,
					...(parentToolCallId ? { parentToolCallId } : {}),
					input: args as Record<string, unknown>,
					content: result.content,
					details: result.details,
					...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
					isError,
					usage: result.usage,
				})
			: undefined;

		const effectiveIsError = hookResult?.isError ?? isError;
		const rawContent = hookResult?.content ?? result.content ?? [];
		// nycode: K13 central cap for extension/MCP tool results, after the extension hooks. Nested calls feed
		// scripts that parse the text, so only the model-facing top-level result is capped.
		const hookedContent =
			parentToolCallId === undefined ? await capToolResultContent(toolCall.name, rawContent) : rawContent;
		// nycode: K8 timeout hint as its own block, after the extension hooks (parity with the pre-migration Nycode extension)
		const hinted = withTimeoutHint(toolCall.name, effectiveIsError, hookedContent);
		const loopNote =
			parentToolCallId === undefined && this.#s.experimental("loopGuard")
				? this.#s.toolLoopGuard.record(toolCall.name, args)
				: undefined;
		const content = loopNote ? [...hinted, { type: "text" as const, text: loopNote }] : hinted;
		// Runs after the extension hook so images injected or replaced by extensions are normalized too.
		const resizeOptions = this.#s.models.limitsModel()?.inputLimits?.images?.resize;
		const normalizedContent = await normalizeToolResultImages(content, {
			autoResizeImages: this.#s.settingsManager.getImageAutoResize(),
			...(resizeOptions ? { resizeOptions } : {}),
		});

		if (!hookResult && normalizedContent === rawContent) {
			return undefined;
		}

		// The hook result already dropped structured content that replaced content no longer matches.
		return {
			content: normalizedContent,
			details: hookResult?.details,
			structuredContent: hookResult ? hookResult.structuredContent : result.structuredContent,
			isError: effectiveIsError,
			usage: hookResult?.usage,
		};
	}

	/**
	 * Run a call that the tool call `parentToolCallId` made through `ctx.executeTool()`. It goes
	 * through the agent's tool pipeline with the session's hooks, against the callable tools.
	 */
	async executeNestedToolCall(
		parentToolCallId: string,
		name: string,
		args: unknown,
		options: ExecuteToolOptions,
	): Promise<AgentToolCallOutcome> {
		this.#s.nestedToolCalls ??= new NestedToolCallRunner({
			getTools: () => this.#s.tools.getCallableTools(),
			isSequential: () => this.#s.agent.toolExecution === "sequential",
			runToolCall: (toolCall, parentId, signal, onUpdate) => {
				const assistantMessage = this.#s.transcript.findLastAssistantMessage();
				if (!assistantMessage) {
					return Promise.resolve({
						toolCall,
						result: { content: [{ type: "text", text: "No assistant message issued this call" }], details: {} },
						isError: true,
					});
				}
				return runToolCall(toolCall, {
					tools: this.#s.tools.getCallableTools(),
					assistantMessage,
					context: { messages: this.#s.agent.state.messages, tools: this.#s.agent.state.tools },
					beforeToolCall: (context) => this.beforeToolCall(context, parentId),
					afterToolCall: (context) => this.afterToolCall(context, parentId),
					signal,
					onUpdate,
				});
			},
			emit: async (event) => {
				await this.#s.extensionRunner.emit(event);
				this.#s.dispatch.emit(event);
			},
		});
		return this.#s.nestedToolCalls.execute(parentToolCallId, name, args, options);
	}
}
