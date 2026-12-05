// Executes the parsed commands of RPC mode against the live session.
import type { AgentSession } from "../../../core/agent-session/agent-session.ts";
import type { AgentSessionRuntime } from "../../../core/agent-session/agent-session-runtime.ts";
import type { PromptOptions } from "../../../core/agent-session/agent-session-types.ts";
import { MIN_FRAME_LIMIT_BYTES } from "../frame-limit.ts";
import { collectSlashCommands, type RpcControlPlane } from "../rpc-control.ts";
import { MAX_PROMPT_ID_LENGTH, type PromptIdStore } from "../rpc-idempotency.ts";
import type { RpcCommand, RpcPromptErrorEvent, RpcResponse, RpcSessionState } from "../rpc-types.ts";
import { MAX_LIVE_WAITERS, type RpcWaiters } from "../rpc-wait.ts";

/** A successful response; `id` is left out when the command had none. */
export function rpcSuccess<T extends RpcCommand["type"]>(
	id: string | undefined,
	command: T,
	data?: object | null,
): RpcResponse {
	const idPart = id === undefined ? {} : { id };
	if (data === undefined) {
		return { ...idPart, type: "response", command, success: true } as RpcResponse;
	}
	return { ...idPart, type: "response", command, success: true, data } as RpcResponse;
}

/** A failure response; `id` is left out when the command had none. */
export function rpcError(id: string | undefined, command: string, message: string): RpcResponse {
	return { ...(id !== undefined ? { id } : {}), type: "response", command, success: false, error: message };
}

export interface RpcCommandHandlerDeps {
	runtimeHost: AgentSessionRuntime;
	/** The live session; a session switch replaces it. */
	getSession: () => AgentSession;
	controlPlane: RpcControlPlane;
	promptIds: PromptIdStore;
	waiters: RpcWaiters;
	isBusy: () => boolean;
	hasPendingUiRequests: () => boolean;
	output: (message: object) => void;
	/** Applies `set_frame_limit` once validated: a byte cap, or undefined to remove it. */
	setFrameLimit: (maxBytes: number | undefined) => void;
	/** Defers an extension-requested shutdown while a prompt is being handled; the returned function releases it. */
	holdShutdown: () => () => void;
}

/** The handler of one parsed command: its response, or undefined when the command answers on its own (`prompt`). */
export function createRpcCommandHandler(
	deps: RpcCommandHandlerDeps,
): (command: RpcCommand) => Promise<RpcResponse | undefined> {
	const { runtimeHost, controlPlane, promptIds, waiters, isBusy, hasPendingUiRequests, output } = deps;

	return async (command) => {
		const id = command.id;
		const session = deps.getSession();
		// Wire input: a key that is not a non-empty string cannot name a command, and ignoring it would run twice.
		if (command.type === "prompt" || command.type === "steer" || command.type === "follow_up") {
			const { promptId } = command;
			if (promptId !== undefined && !(typeof promptId === "string" && promptId)) {
				return rpcError(id, command.type, "promptId must be a non-empty string");
			}
			if (promptId !== undefined && promptId.length > MAX_PROMPT_ID_LENGTH) {
				return rpcError(id, command.type, `promptId must be at most ${MAX_PROMPT_ID_LENGTH} characters`);
			}
		}

		switch (command.type) {
			// =================================================================
			// Handshake & Control Plane (v2)
			// =================================================================

			case "initialize": {
				return rpcSuccess(id, "initialize", controlPlane.initialize(session, command.capabilities));
			}

			case "set_permission_mode": {
				const result = controlPlane.setPermissionMode(command.mode, command.bypass);
				return rpcSuccess(id, "set_permission_mode", result);
			}

			case "mcp_status": {
				const servers = await controlPlane.getMcpStatus(session);
				return rpcSuccess(id, "mcp_status", { servers });
			}

			case "mcp_reconnect": {
				const result = await controlPlane.reconnectMcpServer(command.serverName);
				return rpcSuccess(id, "mcp_reconnect", result);
			}

			case "mcp_toggle": {
				const result = await controlPlane.toggleMcpServer(session, command.serverName, command.enabled);
				return rpcSuccess(id, "mcp_toggle", result);
			}

			case "stop_task": {
				const result = controlPlane.stopTask(command.taskId);
				return rpcSuccess(id, "stop_task", result);
			}

			case "get_context_usage": {
				const breakdown = controlPlane.getContextUsage(session);
				return rpcSuccess(id, "get_context_usage", breakdown);
			}

			// =================================================================
			// Prompting
			// =================================================================

			case "prompt": {
				const { promptId } = command;
				const duplicate = promptId === undefined ? undefined : promptIds.claim("prompt", promptId, id);
				if (duplicate) return duplicate;
				// Start prompt handling immediately, but emit the authoritative response only after
				// prompt preflight succeeds. Queued and immediately handled prompts also count as success.
				let preflightSucceeded = false;
				// Extension commands run inside prompt(); defer shutdown requests until it settles.
				const releaseShutdown = deps.holdShutdown();
				const promptOptions: PromptOptions = {
					source: "rpc",
					...(command.images !== undefined ? { images: command.images } : {}),
					...(command.streamingBehavior !== undefined ? { streamingBehavior: command.streamingBehavior } : {}),
					...(command.verbatim !== undefined ? { verbatim: command.verbatim } : {}),
					preflightResult: (disposition) => {
						preflightSucceeded = true;
						const accepted = rpcSuccess(id, "prompt", { disposition });
						if (promptId !== undefined) promptIds.accept("prompt", promptId, accepted);
						output(accepted);
					},
				};
				void session
					.prompt(command.message, promptOptions)
					.catch((e: unknown) => {
						const message = e instanceof Error ? e.message : String(e);
						if (!preflightSucceeded) {
							const failed = rpcError(id, "prompt", message);
							if (promptId !== undefined) promptIds.reject("prompt", promptId, failed);
							output(failed);
						} else {
							const promptError: RpcPromptErrorEvent = {
								type: "prompt_error",
								...(id !== undefined ? { id } : {}),
								error: message,
							};
							output(promptError);
						}
					})
					.finally(() => {
						// Settled without any answer: free the key so a resend runs and a waiting duplicate answers.
						if (promptId !== undefined && !preflightSucceeded) {
							promptIds.reject(
								"prompt",
								promptId,
								rpcError(id, "prompt", "Prompt ended without being accepted"),
							);
						}
						releaseShutdown();
					});
				return undefined;
			}

			case "steer": {
				return promptIds.run("steer", command.promptId, id, async () =>
					rpcSuccess(id, "steer", {
						disposition: await session.steer(command.message, command.images, { source: "rpc" }),
					}),
				);
			}

			case "follow_up": {
				return promptIds.run("follow_up", command.promptId, id, async () =>
					rpcSuccess(id, "follow_up", {
						disposition: await session.followUp(command.message, command.images, { source: "rpc" }),
					}),
				);
			}

			case "wait": {
				// Wire input: a non-number would make the timer fire at once or never.
				if (command.timeoutMs !== undefined && !(Number.isFinite(command.timeoutMs) && command.timeoutMs >= 0)) {
					return rpcError(id, "wait", "timeoutMs must be a non-negative number");
				}
				const interactionPending = hasPendingUiRequests() || controlPlane.hasPendingRequests;
				if (!isBusy() || interactionPending) return rpcSuccess(id, "wait", { timedOut: false });
				if (waiters.size >= MAX_LIVE_WAITERS) {
					return rpcError(id, "wait", `too many pending wait commands (max ${MAX_LIVE_WAITERS})`);
				}
				return rpcSuccess(id, "wait", await waiters.wait(command.timeoutMs));
			}

			case "abort": {
				await session.abort();
				return rpcSuccess(id, "abort");
			}

			case "clear_queue": {
				return rpcSuccess(id, "clear_queue", session.clearQueue());
			}

			case "new_session": {
				const options = command.parentSession ? { parentSession: command.parentSession } : undefined;
				const result = await runtimeHost.newSession(options);
				return rpcSuccess(id, "new_session", result);
			}

			// =================================================================
			// State
			// =================================================================

			case "get_state": {
				const state: RpcSessionState = {
					...(session.model !== undefined ? { model: session.model } : {}),
					thinkingLevel: session.thinkingLevel,
					isStreaming: session.isStreaming,
					isCompacting: session.isCompacting,
					steeringMode: session.steeringMode,
					followUpMode: session.followUpMode,
					...(session.sessionFile !== undefined ? { sessionFile: session.sessionFile } : {}),
					sessionId: session.sessionId,
					...(session.sessionName !== undefined ? { sessionName: session.sessionName } : {}),
					autoCompactionEnabled: session.autoCompactionEnabled,
					messageCount: session.messages.length,
					pendingMessageCount: session.pendingMessageCount,
				};
				return rpcSuccess(id, "get_state", state);
			}

			// =================================================================
			// Model
			// =================================================================

			case "set_model": {
				const models = session.modelRuntime.getAvailableSnapshot();
				const model = models.find((m) => m.provider === command.provider && m.id === command.modelId);
				if (!model) {
					return rpcError(id, "set_model", `Model not found: ${command.provider}/${command.modelId}`);
				}
				await session.setModel(model);
				return rpcSuccess(id, "set_model", model);
			}

			case "cycle_model": {
				const result = await session.cycleModel();
				if (!result) {
					return rpcSuccess(id, "cycle_model", null);
				}
				return rpcSuccess(id, "cycle_model", result);
			}

			case "get_available_models": {
				const models = session.modelRuntime.getAvailableSnapshot();
				return rpcSuccess(id, "get_available_models", { models });
			}

			// =================================================================
			// Thinking
			// =================================================================

			case "set_thinking_level": {
				session.setThinkingLevel(command.level);
				return rpcSuccess(id, "set_thinking_level");
			}

			case "cycle_thinking_level": {
				const level = session.cycleThinkingLevel();
				if (!level) {
					return rpcSuccess(id, "cycle_thinking_level", null);
				}
				return rpcSuccess(id, "cycle_thinking_level", { level });
			}

			case "get_available_thinking_levels": {
				const levels = session.getAvailableThinkingLevels();
				return rpcSuccess(id, "get_available_thinking_levels", { levels });
			}

			// =================================================================
			// Queue Modes
			// =================================================================

			case "set_steering_mode": {
				session.setSteeringMode(command.mode);
				return rpcSuccess(id, "set_steering_mode");
			}

			case "set_frame_limit": {
				// Wire input: a client may send anything here.
				const max = command.maxBytes;
				if (max !== null && (typeof max !== "number" || !Number.isFinite(max) || max < MIN_FRAME_LIMIT_BYTES))
					return rpcError(id, "set_frame_limit", `maxBytes must be null or a number >= ${MIN_FRAME_LIMIT_BYTES}`);
				deps.setFrameLimit(max ?? undefined);
				return rpcSuccess(id, "set_frame_limit");
			}

			case "set_follow_up_mode": {
				session.setFollowUpMode(command.mode);
				return rpcSuccess(id, "set_follow_up_mode");
			}

			// =================================================================
			// Compaction
			// =================================================================

			case "compact": {
				const result = await session.compact(command.customInstructions);
				return rpcSuccess(id, "compact", result);
			}

			case "set_auto_compaction": {
				session.setAutoCompactionEnabled(command.enabled);
				return rpcSuccess(id, "set_auto_compaction");
			}

			// =================================================================
			// Retry
			// =================================================================

			case "set_auto_retry": {
				session.setAutoRetryEnabled(command.enabled);
				return rpcSuccess(id, "set_auto_retry");
			}

			case "abort_retry": {
				session.abortRetry();
				return rpcSuccess(id, "abort_retry");
			}

			// =================================================================
			// Bash
			// =================================================================

			case "bash": {
				const gated = await session.gateUserBashCall(command.command);
				if (gated?.block) {
					return rpcError(id, "bash", gated.reason ?? "Command blocked by permission policy");
				}

				const eventResult = await session.extensionRunner.emitUserBash({
					type: "user_bash",
					command: command.command,
					excludeFromContext: command.excludeFromContext ?? false,
					cwd: session.sessionManager.getCwd(),
				});

				const bashOptions =
					command.excludeFromContext === undefined ? {} : { excludeFromContext: command.excludeFromContext };
				if (eventResult?.result) {
					session.recordBashResult(command.command, eventResult.result, bashOptions);
					return rpcSuccess(id, "bash", eventResult.result);
				}

				const result = await session.executeBash(command.command, undefined, {
					...bashOptions,
					...(id !== undefined ? { id } : {}),
					...(eventResult?.operations !== undefined ? { operations: eventResult.operations } : {}),
				});
				return rpcSuccess(id, "bash", result);
			}

			case "abort_bash": {
				session.abortBash();
				return rpcSuccess(id, "abort_bash");
			}

			// =================================================================
			// Session
			// =================================================================

			case "get_session_stats": {
				const stats = session.getSessionStats();
				return rpcSuccess(id, "get_session_stats", stats);
			}

			case "export_html": {
				const path = await session.exportToHtml(command.outputPath);
				return rpcSuccess(id, "export_html", { path });
			}

			case "switch_session": {
				const result = await runtimeHost.switchSession(command.sessionPath);
				return rpcSuccess(id, "switch_session", result);
			}

			case "fork": {
				const result = await runtimeHost.fork(command.entryId);
				return rpcSuccess(id, "fork", { text: result.selectedText, cancelled: result.cancelled });
			}

			case "clone": {
				const leafId = session.sessionManager.getLeafId();
				if (!leafId) {
					return rpcError(id, "clone", "Cannot clone session: no current entry selected");
				}
				const result = await runtimeHost.fork(leafId, { position: "at" });
				return rpcSuccess(id, "clone", { cancelled: result.cancelled });
			}

			case "get_fork_messages": {
				const messages = session.getUserMessagesForForking();
				return rpcSuccess(id, "get_fork_messages", { messages });
			}

			case "get_entries": {
				const sessionManager = session.sessionManager;
				let entries = sessionManager.getEntries();
				if (command.since !== undefined) {
					const sinceIndex = entries.findIndex((e) => e.id === command.since);
					if (sinceIndex === -1) {
						return rpcError(id, "get_entries", `Entry not found: ${command.since}`);
					}
					entries = entries.slice(sinceIndex + 1);
				}
				return rpcSuccess(id, "get_entries", { entries, leafId: sessionManager.getLeafId() });
			}

			case "get_tree": {
				const sessionManager = session.sessionManager;
				return rpcSuccess(id, "get_tree", { tree: sessionManager.getTree(), leafId: sessionManager.getLeafId() });
			}

			case "get_last_assistant_text": {
				const text = session.getLastAssistantText();
				return rpcSuccess(id, "get_last_assistant_text", { text });
			}

			case "set_session_name": {
				const name = command.name.trim();
				if (!name) {
					return rpcError(id, "set_session_name", "Session name cannot be empty");
				}
				session.setSessionName(name);
				return rpcSuccess(id, "set_session_name");
			}

			case "rewind_files": {
				const result = await controlPlane.rewindFiles(command.entryId, command.userMessageId, command.dryRun);
				return rpcSuccess(id, "rewind_files", result);
			}

			// =================================================================
			// Messages
			// =================================================================

			case "get_messages": {
				return rpcSuccess(id, "get_messages", { messages: session.messages });
			}

			// =================================================================
			// Commands (available for invocation via prompt)
			// =================================================================

			case "get_commands": {
				return rpcSuccess(id, "get_commands", { commands: collectSlashCommands(session) });
			}

			default: {
				const unknownCommand = command as { type: string };
				return rpcError(id, unknownCommand.type, `Unknown command: ${unknownCommand.type}`);
			}
		}
	};
}
