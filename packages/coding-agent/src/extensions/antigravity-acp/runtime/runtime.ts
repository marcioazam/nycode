import type { ContentBlock, InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import {
	type Context,
	collapseSystemMessages,
	getCurrentSystemPrompt,
	getCurrentTools,
	normalizeContext,
	type SimpleStreamOptions,
	type ToolResultMessage,
} from "@nycode/ai";
import {
	AUTOMATED_TURN_REFUSED,
	authMethodFor,
	automationOverrideEnabled,
	harnessFor,
	THIN_CLIENT_ONLY,
} from "../acp/policy/compliance.ts";
import { confirmsPermissionMode, permissionModeId } from "../acp/policy/permission-policy.ts";
import { credentialRejection, quotaExhaustion } from "../acp/policy/quota.ts";
import { AntigravityAcpError, abortError } from "../acp/protocol/errors.ts";
import { ensureAntigravityAcpReady } from "../acp/setup/setup.ts";
import type { PermissionMode, ToolActivityMode } from "../config.ts";
import { piToolFingerprint } from "../mcp/bridge.ts";
import { resolveAcpModelId } from "../models.ts";
import {
	buildPromptParts,
	currentSystemInstructions,
	type HumanInput,
	humanPromptParts,
	type PromptParts,
} from "../stream/context.ts";
import { PiEventWriter } from "../stream/pi-events.ts";
import { usageFromPrompt } from "../stream/usage.ts";
import { AccountRuntime } from "./account.ts";
import {
	type AntigravityModel,
	abortTurn,
	type Binding,
	cancelPermission,
	cancelPiTools,
	findPermissionResult,
	findToolResult,
	instructionFingerprint,
	isAbort,
	isConnectionDead,
	messageFingerprint,
	messagesFingerprint,
	type PermissionView,
	permissionView,
	type RuntimeSnapshot,
	toMcpToolResult,
} from "./bindings.ts";

export { MANAGED_AUTH_MARKER, PERMISSION_RESULT_KIND, PERMISSION_TOOL_NAME } from "../constants.ts";
export type {
	AntigravityConnectionFactory,
	AntigravityRuntimeOptions,
	ManualGoogleLoginInteraction,
	PermissionToolResult,
	PermissionView,
	RuntimeSnapshot,
} from "./bindings.ts";

const MAX_QUEUED_INPUTS = 8;

export class AntigravityRuntime extends AccountRuntime {
	stream(model: AntigravityModel, context: Context, options: SimpleStreamOptions = {}): PiEventWriter {
		const writer = new PiEventWriter(model);
		// ACP has no mid-conversation system-message API. Replay Pi's prompt/tool
		// deltas into a checkpoint; its fingerprint invalidates stale warm sessions.
		try {
			const transcript = collapseSystemMessages(normalizeContext(context));
			const systemPrompt = getCurrentSystemPrompt(transcript.messages);
			const contextTools = getCurrentTools(transcript.messages);
			const resolvedContext: Context = {
				messages: transcript.messages,
				...(systemPrompt !== undefined ? { systemPrompt } : {}),
				...(contextTools !== undefined ? { tools: contextTools } : {}),
			};
			currentSystemInstructions(resolvedContext);
			if (options.signal?.aborted) throw abortError();
			writer.start();
			void this.runQueued(model, resolvedContext, options, writer)
				.then(() => {
					if (!writer.finished) {
						writer.fail(
							new AntigravityAcpError(
								"protocol",
								"Antigravity ACP stream ended without completing the response",
							),
							options.signal?.aborted === true,
						);
					}
				})
				.catch((error: unknown) => {
					writer.fail(error, options.signal?.aborted === true || isAbort(error));
				});
		} catch (error) {
			writer.fail(error, options.signal?.aborted === true || isAbort(error));
		}
		return writer;
	}

	setPermissionMode(mode: PermissionMode): Promise<void> {
		const change = this.modeChanges.then(async () => {
			this.assertActive();
			this.permissionMode = mode;
			await Promise.all(
				[...this.resolvedBindings].map(async (binding) => {
					if (binding.mode === mode && this.confirmedMode(binding) === mode) return;
					// Never change policy under an executing turn or leave an unsupported session alive.
					const modeId = permissionModeId(binding.connection.getSessionState(binding.session.sessionId), mode);
					if (!binding.turnCompletion && modeId !== undefined) {
						binding.pendingMode = { mode, modeId };
						try {
							await binding.connection.setMode(binding.session.sessionId, modeId);
							if (
								this.resolvedBindings.has(binding) &&
								confirmsPermissionMode(
									binding.connection.getSessionState(binding.session.sessionId),
									mode,
									modeId,
								)
							) {
								binding.mode = mode;
								binding.modeId = modeId;
								return;
							}
						} catch {
							/* Close below; the next turn must negotiate again. */
						} finally {
							if (binding.pendingMode?.mode === mode && binding.pendingMode.modeId === modeId) {
								binding.pendingMode = undefined;
							}
						}
					}
					await this.invalidateBinding(binding);
				}),
			);
		});
		this.modeChanges = change.catch(() => undefined);
		return change;
	}

	setToolActivityMode(mode: ToolActivityMode): void {
		this.toolActivityMode = mode;
	}

	getPermission(requestId: string): PermissionView | undefined {
		for (const binding of this.resolvedBindings) {
			if (binding.permission?.id === requestId) return permissionView(binding.permission);
		}
		return undefined;
	}

	async snapshot(includeStderr = false): Promise<RuntimeSnapshot> {
		const entries = [...this.bindings.entries()];
		const processes = await Promise.all(
			entries.map(async ([key, pending]) => {
				const binding = await pending;
				const pid = binding.connection.process.pid;
				return {
					key,
					...(pid === undefined ? {} : { pid }),
					generation: binding.connection.process.generation,
					sessionId: binding.session.sessionId,
					modelId: binding.modelId,
					confirmedPermissionMode: binding.mode,
					confirmedAcpModeId: binding.modeId,
					omittedTools: binding.omittedTools,
					alive: binding.connection.process.alive,
					waitingForPermission: binding.permission !== undefined,
					waitingForTools: binding.pendingTools.size,
					agentVersion: binding.initialize.agentInfo?.version,
					mcpHttp: binding.initialize.agentCapabilities?.mcpCapabilities?.http === true,
					restored: binding.restored,
					ignoredStdoutNoiseLines: binding.connection.process.ignoredStdoutNoiseLines,
					...(includeStderr ? { stderrTail: binding.connection.process.stderrTail } : {}),
					...(binding.connection.diagnosticsPath ? { diagnosticsPath: binding.connection.diagnosticsPath } : {}),
				};
			}),
		);
		return {
			bindings: processes.length,
			permissionMode: this.permissionMode,
			toolActivityMode: this.toolActivityMode,
			metrics: this.metrics.snapshot(),
			processes,
		};
	}

	close(): Promise<void> {
		this.disposed = true;
		if (!this.closePromise) this.closePromise = this.closeBindings();
		return this.closePromise;
	}

	/** Closes one Pi session's binding but keeps its saved record so a later turn can resume it. */
	async closeSession(piSessionId: string): Promise<void> {
		const key = `sid:${piSessionId}`;
		this.bumpSessionEpoch(key);
		this.queues.delete(key);
		const binding = await this.bindings.get(key)?.catch(() => undefined);
		if (!binding) return;
		const completion = binding.turnCompletion;
		if (completion) {
			abortTurn(binding);
			void binding.connection.cancel(binding.session.sessionId).catch(() => undefined);
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				completion,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, 1_500);
					timer.unref?.();
				}),
			]);
			clearTimeout(timer);
		}
		await this.dropBinding(key, binding, false);
	}

	protected async runQueued(
		model: AntigravityModel,
		context: Context,
		options: SimpleStreamOptions,
		writer: PiEventWriter,
	): Promise<void> {
		this.assertActive();
		const epoch = this.bindingEpoch;
		// One-off requests (e.g. compaction summaries) never keep or save a session.
		const persistent = Boolean(options.sessionId) && options.cacheRetention !== "none";
		const key = persistent
			? `sid:${options.sessionId}`
			: (this.findContinuationKey(context) ?? `ephemeral:${crypto.randomUUID()}`);
		const sessionEpoch = this.sessionEpoch(key);
		const harness = harnessFor(authMethodFor(options.apiKey));
		// Thin client (oauth-personal): only a person's turn in an interactive session reaches agy (compliance.ts).
		if (
			harness === "thin" &&
			!automationOverrideEnabled() &&
			!(persistent && options.sessionId && this.humanSessions.has(options.sessionId))
		) {
			throw new AntigravityAcpError("auth", THIN_CLIENT_ONLY);
		}
		const mode = this.permissionMode;
		this.retainBusyKey(key);
		try {
			if (this.ensureAgent) await ensureAntigravityAcpReady();
			await this.modeChanges;
			this.assertSessionEpoch(key, epoch, sessionEpoch);
			// Thin: no nycode tools, instructions or replayed history reach agy; agy owns all three.
			const tools = harness === "thin" ? [] : (context.tools ?? []);
			const instructions = harness === "thin" ? "" : currentSystemInstructions(context);
			const acpModelId = resolveAcpModelId(model, options.reasoning);
			let binding = await this.getBinding(
				key,
				model,
				acpModelId,
				options.apiKey,
				writer,
				tools,
				options.signal,
				instructions,
			);
			await this.modeChanges;
			this.assertSessionEpoch(key, epoch, sessionEpoch);
			// Check before continuation early returns as well as before fresh prompts.
			if (
				binding.mode !== mode ||
				this.confirmedMode(binding) !== mode ||
				binding.toolFingerprint !== piToolFingerprint(tools)
			) {
				await this.invalidateBinding(binding);
				this.assertSessionEpoch(key, epoch, sessionEpoch);
				binding = await this.getBinding(
					key,
					model,
					acpModelId,
					options.apiKey,
					writer,
					tools,
					options.signal,
					instructions,
				);
			} else if (isConnectionDead(binding.connection)) {
				await this.dropBinding(key, binding, false);
				this.assertSessionEpoch(key, epoch, sessionEpoch);
				binding = await this.getBinding(
					key,
					model,
					acpModelId,
					options.apiKey,
					writer,
					tools,
					options.signal,
					instructions,
				);
			}

			// Permission and Pi tool results resume the still-running ACP prompt rather than
			// starting a second Antigravity turn. One inference can raise a pi-bridge call and a
			// permission request together; Pi answers both in one continuation, so resolve both.
			if (!binding.turnCompletion) {
				if (binding.permission) cancelPermission(binding);
				if (binding.pendingTools.size > 0)
					cancelPiTools(binding, "Antigravity turn ended before Pi returned the tool result");
			}
			if (binding.permission || binding.pendingTools.size > 0) {
				const permission = binding.permission;
				const permissionResult = permission ? findPermissionResult(context, permission.id) : undefined;
				const results = [...binding.pendingTools.values()].map((pending) => ({
					pending,
					message: findToolResult(context, pending.invocation.id, pending.invocation.name),
				}));
				const completeResults = results.filter(
					(entry): entry is { pending: (typeof entry)["pending"]; message: ToolResultMessage } =>
						entry.message !== undefined,
				);
				if ((permission && !permissionResult) || completeResults.length !== results.length) {
					cancelPermission(binding);
					cancelPiTools(binding, "Pi continued without returning every requested tool result");
					await this.dropBinding(key, binding);
					this.assertSessionEpoch(key, epoch, sessionEpoch);
					binding = await this.getBinding(
						key,
						model,
						acpModelId,
						options.apiKey,
						writer,
						tools,
						options.signal,
						instructions,
					);
				} else {
					binding.writer = writer;
					this.touchBinding(binding);
					this.noteContinuationInstructions(binding, context);
					binding.pendingContextCount = context.messages.length;
					binding.pendingContextFingerprint = messagesFingerprint(context.messages);
					this.commitProgress(binding);
					for (const { pending, message } of completeResults) {
						binding.pendingTools.delete(pending.invocation.id);
						pending.resolve(toMcpToolResult(message));
					}
					if (permission && permissionResult) {
						binding.permission = undefined;
						clearTimeout(permission.timer);
						if (
							!permissionResult.cancelled &&
							permissionResult.optionId &&
							permission.request.options.some((option) => option.optionId === permissionResult.optionId)
						) {
							permission.resolve({ outcome: { outcome: "selected", optionId: permissionResult.optionId } });
						} else {
							permission.resolve({ outcome: { outcome: "cancelled" } });
						}
					}
					await this.awaitContinuation(binding, options.signal);
					if (!writer.finished) {
						writer.fail(
							new AntigravityAcpError(
								"protocol",
								permission
									? "Antigravity ACP permission continuation ended without completing the response"
									: "Antigravity ACP tool continuation ended without completing the response",
							),
							options.signal?.aborted === true,
						);
					}
					return;
				}
			}

			const previous = this.queues.get(key) ?? Promise.resolve();
			let release: () => void = () => {};
			const queue = new Promise<void>((resolve) => {
				release = resolve;
			});
			this.queues.set(key, queue);
			await previous;

			let completeTurn: (() => void) | undefined;
			let onTurnAbort: (() => void) | undefined;
			try {
				if (options.signal?.aborted) throw abortError();
				await this.modeChanges;
				this.assertSessionEpoch(key, epoch, sessionEpoch);
				// A queued caller may hold an obsolete binding after shutdown/mode changes.
				binding = await this.getBinding(
					key,
					model,
					acpModelId,
					options.apiKey,
					writer,
					tools,
					options.signal,
					instructions,
				);
				if (
					binding.needsReconstruction ||
					binding.mode !== mode ||
					this.confirmedMode(binding) !== mode ||
					binding.toolFingerprint !== piToolFingerprint(tools) ||
					// Thin: agy owns the history, so nycode's transcript (where hooks inject per-turn messages) never
					// invalidates the warm session; dropping it cost ~4 s per turn and lost agy's own context.
					(harness === "full" &&
						(context.messages.length < binding.messageCount ||
							messagesFingerprint(context.messages.slice(0, binding.messageCount)) !==
								binding.historyFingerprint))
				) {
					await this.dropBinding(key, binding, true);
					this.assertSessionEpoch(key, epoch, sessionEpoch);
					binding = await this.getBinding(
						key,
						model,
						acpModelId,
						options.apiKey,
						writer,
						tools,
						options.signal,
						instructions,
					);
				}
				binding.writer = writer;
				if (binding.modelId !== acpModelId) {
					try {
						await binding.connection.setModel(binding.session.sessionId, acpModelId, options.signal);
						binding.modelId = acpModelId;
					} catch (error) {
						// A split selection can change the base before effort fails. Neither
						// the warm cache nor its saved session is trustworthy after failure.
						await this.invalidateBinding(binding);
						throw error;
					}
				}

				const fresh = binding.messageCount === 0;
				let unseenStart = binding.messageCount;
				const expected = context.messages[unseenStart];
				if (
					!fresh &&
					expected?.role === "assistant" &&
					binding.expectedAssistantFingerprint === messageFingerprint(expected)
				) {
					unseenStart += 1;
				}
				// Thin: a turn with no new typed input (hook, goal, auto-retry, lost continuation) is automation; refuse it.
				const typed = harness === "thin" ? this.humanInputs.get(options.sessionId ?? "") : undefined;
				if (harness === "thin" && !automationOverrideEnabled() && !typed?.length)
					throw new AntigravityAcpError("auth", AUTOMATED_TURN_REFUSED);
				const parts = adaptPromptToCapabilities(
					typed
						? humanPromptParts(typed, context.messages.length)
						: buildPromptParts(context, fresh, unseenStart, true),
					binding.initialize,
				);
				await this.modeChanges;
				if (options.signal?.aborted) throw abortError();
				this.assertSessionEpoch(key, epoch, sessionEpoch);
				if (binding.mode !== mode || this.confirmedMode(binding) !== mode) {
					await this.invalidateBinding(binding);
					throw new AntigravityAcpError("protocol", "Permission mode changed before prompting; retry the turn");
				}
				if (isConnectionDead(binding.connection)) {
					await this.dropBinding(key, binding, false);
					throw new AntigravityAcpError("process_exit", "Antigravity ACP connection closed before prompting");
				}
				binding.instructionsFingerprint = harness === "thin" ? "thin" : instructionFingerprint(context);
				binding.needsReconstruction = false;
				binding.pendingContextCount = context.messages.length;
				binding.pendingContextFingerprint = messagesFingerprint(context.messages);
				binding.contextUsed = undefined;
				binding.inferences = 0;
				binding.turnCompletion = new Promise<void>((resolve) => {
					completeTurn = resolve;
				});
				this.touchBinding(binding);
				if (options.signal) {
					const promptBinding = binding;
					onTurnAbort = () => abortTurn(promptBinding);
					options.signal.addEventListener("abort", onTurnAbort, { once: true });
					if (options.signal.aborted) onTurnAbort();
				}
				// Consumed once sent: one typed input drives exactly one agy turn.
				if (typed && this.humanInputs.get(options.sessionId ?? "") === typed)
					this.humanInputs.delete(options.sessionId ?? "");
				const response = await binding.connection.prompt(
					{ sessionId: binding.session.sessionId, prompt: parts.prompt },
					options.signal,
				);
				if (onTurnAbort) options.signal?.removeEventListener("abort", onTurnAbort);
				const activeWriter = binding.writer ?? writer;
				if (binding.abortRequested) throw abortError();
				const usage = usageFromPrompt(response, model);
				this.metrics.record(response, usage);
				// agy reports exhaustion as an ordinary reply; fail it before the turn is persisted.
				const replyText = activeWriter.message.content
					.map((block) => (block.type === "text" ? block.text : ""))
					.join("");
				const rejected = usage.totalTokens === 0 ? credentialRejection(replyText) : undefined;
				if (rejected) throw new AntigravityAcpError("auth", rejected);
				const quota =
					usage.totalTokens === 0 || response.stopReason === "refusal" ? quotaExhaustion(replyText) : undefined;
				if (quota) {
					throw new AntigravityAcpError(
						"quota",
						`Antigravity quota exceeded for ${binding.modelId}.${quota.resetAt ? ` Resets at ${quota.resetAt}.` : ""}`,
					);
				}
				if (binding.contextUsed !== undefined) {
					// Pi checks input + cacheRead for silent overflow, not totalTokens. For multiple inferences,
					// only the latest context size is known, not its cache split; metrics above keep billed totals.
					// Legacy agy can count cache reads twice in `used`; ACP 1.5.0 does not. Correct only
					// a single inference whose reconciled prompt total proves that exact discrepancy.
					// Never subtract aggregate cache reads from a multi-inference context update.
					const contextUsed =
						binding.inferences === 1 && binding.contextUsed === usage.totalTokens + usage.cacheRead
							? usage.totalTokens
							: binding.contextUsed;
					activeWriter.message.usage = {
						...usage,
						input: binding.inferences > 1 ? binding.contextUsed : usage.input,
						cacheRead: binding.inferences > 1 ? 0 : usage.cacheRead,
						totalTokens: contextUsed,
					};
				} else activeWriter.message.usage = usage;
				activeWriter.message.rawStopReason = response.stopReason;
				binding.messageCount = binding.pendingContextCount || parts.messageCount;
				binding.historyFingerprint = binding.pendingContextFingerprint;
				binding.expectedAssistantFingerprint = messageFingerprint(activeWriter.message);
				this.persistBinding(binding);
				switch (response.stopReason) {
					case "cancelled":
						throw abortError();
					case "max_tokens":
					case "max_turn_requests":
						activeWriter.done("length");
						break;
					default:
						activeWriter.done("stop");
				}
			} catch (error) {
				if ((binding.permission || binding.pendingTools.size > 0) && (binding.writer ?? writer).finished) {
					this.commitProgress(binding, (binding.writer ?? writer).message);
				}
				if (isAbort(error) || binding.abortRequested) abortTurn(binding);
				// Evict closing connections before failing the stream can wake a retry.
				if (isConnectionDead(binding.connection)) await this.dropBinding(key, binding);
				binding.writer?.fail(error, isAbort(error));
				throw error;
			} finally {
				if (onTurnAbort) options.signal?.removeEventListener("abort", onTurnAbort);
				// ACP can time out before Pi's tool finishes; replay late results in a new prompt, not a dead continuation.
				cancelPermission(binding);
				cancelPiTools(binding, "Antigravity prompt ended before Pi returned the tool result");
				completeTurn?.();
				binding.turnCompletion = undefined;
				binding.abortRequested = false;
				binding.writer = undefined;
				this.touchBinding(binding);
				release();
				if (this.queues.get(key) === queue) this.queues.delete(key);
				if (!persistent) await this.dropBinding(key, binding);
				else if (this.bindings.size > this.maxBindings) void this.evictForCapacity();
			}
		} finally {
			this.releaseBusyKey(key);
		}
	}

	protected async awaitContinuation(binding: Binding, signal?: AbortSignal): Promise<void> {
		const completion = binding.turnCompletion;
		if (!completion) throw new AntigravityAcpError("protocol", "Antigravity prompt ended before Pi could continue");
		if (!signal) {
			await completion;
			return;
		}
		let killTimer: ReturnType<typeof setTimeout> | undefined;
		const abort = () => {
			if (binding.turnCompletion !== completion || binding.abortRequested) return;
			abortTurn(binding);
			void binding.connection.cancel(binding.session.sessionId).catch(() => undefined);
			killTimer = setTimeout(() => {
				if (binding.turnCompletion === completion) void binding.connection.close();
			}, 1_500);
			killTimer.unref?.();
		};
		if (signal.aborted) abort();
		else signal.addEventListener("abort", abort, { once: true });
		try {
			await completion;
		} finally {
			signal.removeEventListener("abort", abort);
			if (killTimer) clearTimeout(killTimer);
		}
	}

	protected findContinuationKey(context: Context): string | undefined {
		for (const binding of this.resolvedBindings) {
			if (!binding.turnCompletion) continue;
			if (binding.permission && findPermissionResult(context, binding.permission.id)) return binding.key;
			if (
				binding.pendingTools.size > 0 &&
				[...binding.pendingTools.values()].every((pending) =>
					findToolResult(context, pending.invocation.id, pending.invocation.name),
				)
			) {
				return binding.key;
			}
		}
		return undefined;
	}

	/** Interactive TUI sessions whose turns a person types; only these may use the oauth-personal thin client. */
	markHumanSession(piSessionId: string, human: boolean): void {
		if (human) this.humanSessions.add(piSessionId);
		else {
			this.humanSessions.delete(piSessionId);
			this.humanInputs.delete(piSessionId);
		}
	}

	/** Queues what a person typed (nycode `input` event, source "interactive") for the next thin-client turn. */
	noteHumanInput(piSessionId: string, input: HumanInput): void {
		if (!this.humanSessions.has(piSessionId)) return;
		const queued = this.humanInputs.get(piSessionId) ?? [];
		// Steering/follow-ups typed before the turn starts go out together; the cap bounds memory.
		this.humanInputs.set(piSessionId, [...queued, input].slice(-MAX_QUEUED_INPUTS));
	}

	protected noteContinuationInstructions(binding: Binding, context: Context): void {
		if (binding.harness === "full" && binding.instructionsFingerprint !== instructionFingerprint(context)) {
			// ACP has no system-update RPC. Finish this immutable prompt, then rebuild;
			// do not persist a fingerprint claiming the new instructions reached ACP.
			binding.needsReconstruction = true;
			if (binding.piSessionId) this.sessionStore?.remove(binding.piSessionId);
		}
	}
}

function adaptPromptToCapabilities(parts: PromptParts, initialize: InitializeResponse): PromptParts {
	const capabilities = initialize.agentCapabilities?.promptCapabilities;
	const output: ContentBlock[] = [];
	for (const block of parts.prompt) {
		if (block.type === "image" && capabilities?.image !== true) {
			throw new AntigravityAcpError("invalid_input", "This Antigravity ACP runtime did not advertise image input");
		}
		if (block.type === "resource" && capabilities?.embeddedContext !== true) {
			const resource = block.resource;
			// Frozen ACP SDK wire union (TextResourceContents | BlobResourceContents).
			if ("text" in resource) output.push({ type: "text", text: resource.text });
			continue;
		}
		output.push(block);
	}
	return { ...parts, prompt: output };
}
