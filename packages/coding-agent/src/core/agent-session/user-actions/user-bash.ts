/**
 * User-initiated bash (`!command`, RPC `bash`): gate, execute with abort, and record the result without breaking
 * tool_use and tool_result ordering while a run is streaming.
 */

import { type BashResult, executeBashWithOperations } from "../../exec/bash-executor.ts";
import { gateUserBash } from "../../permissions/gate.ts";
import type { BashExecutionMessage } from "../../session/messages.ts";
import { type BashOperations, createLocalBashOperations } from "../../tools/shell/bash.ts";

import type { SessionState } from "../state/session-state.ts";

export class UserBash {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Execute a bash command.
	 * Adds result to agent context and session.
	 * @param command The bash command to execute
	 * @param onChunk Optional streaming callback for output
	 * @param options.excludeFromContext If true, command output won't be sent to LLM (!! prefix)
	 * @param options.id Optional identifier included in bash execution update events
	 * @param options.operations Custom BashOperations for remote execution
	 */
	/**
	 * Evaluate user-initiated `!command` / RPC `bash` calls against declarative and native deny rules
	 * before extension hooks run (Achado 20 Breach 3).
	 */
	async gateUserBashCall(command: string): Promise<{ block: true; reason?: string } | undefined> {
		const result = await gateUserBash(command, { runner: this.#s.extensionRunner }, this.#s.sessionManager.getCwd());
		if (result?.block) {
			return { block: true, reason: result.reason };
		}
		return undefined;
	}

	async executeBash(
		command: string,
		onChunk?: (chunk: string) => void,
		options?: { excludeFromContext?: boolean; id?: string; operations?: BashOperations },
	): Promise<BashResult> {
		this.#s.idleCompaction.onUserActivity();
		const abortController = new AbortController();
		this.#s.bashAbortControllers.add(abortController);

		// Apply command prefix if configured (e.g., "shopt -s expand_aliases" for alias support)
		const prefix = this.#s.settingsManager.getShellCommandPrefix();
		const shellPath = this.#s.settingsManager.getShellPath();
		const resolvedCommand = prefix ? `${prefix}\n${command}` : command;
		const localOps = createLocalBashOperations({ shellPath });
		const effectiveOperations =
			options?.operations ??
			(this.#s.sandboxRuntime ? this.#s.sandboxRuntime.wrapBashOperations(localOps) : localOps);

		try {
			const result = await executeBashWithOperations(
				resolvedCommand,
				this.#s.sessionManager.getCwd(),
				effectiveOperations,
				{
					onChunk: (delta) => {
						onChunk?.(delta);
						this.#s.dispatch.emit({ type: "bash_execution_update", id: options?.id, delta });
					},
					signal: abortController.signal,
				},
			);

			this.#s.session.recordBashResult(command, result, options);
			return result;
		} finally {
			this.#s.bashAbortControllers.delete(abortController);
		}
	}

	/**
	 * Record a bash execution result in session history.
	 * Used by executeBash and by extensions that handle bash execution themselves.
	 */
	recordBashResult(command: string, result: BashResult, options?: { excludeFromContext?: boolean }): void {
		const bashMessage: BashExecutionMessage = {
			role: "bashExecution",
			command,
			output: result.output,
			exitCode: result.exitCode,
			cancelled: result.cancelled,
			truncated: result.truncated,
			fullOutputPath: result.fullOutputPath,
			...(result.fullOutputError === undefined ? {} : { fullOutputError: result.fullOutputError }),
			timestamp: Date.now(),
			excludeFromContext: options?.excludeFromContext,
		};

		// If agent is streaming, defer adding to avoid breaking tool_use/tool_result ordering
		if (this.#s.session.isStreaming) {
			// Queue for later - will be flushed on agent_end
			this.#s.pendingBashMessages.push(bashMessage);
		} else {
			this.#s.sessionManager.appendMessage(bashMessage);
			this.#s.transcript.refreshFinalizedContext();
		}
	}

	/**
	 * Cancel running bash command.
	 */
	abortBash(): void {
		for (const abortController of [...this.#s.bashAbortControllers]) {
			abortController.abort();
		}
	}

	/**
	 * Flush pending bash messages to agent state and session.
	 * Called after agent turn completes to maintain proper message ordering.
	 */
	flushPendingBashMessages(): void {
		if (this.#s.pendingBashMessages.length === 0) return;

		for (const bashMessage of this.#s.pendingBashMessages) {
			this.#s.sessionManager.appendMessage(bashMessage);
		}
		this.#s.pendingBashMessages = [];
		this.#s.transcript.refreshFinalizedContext();
	}
}
