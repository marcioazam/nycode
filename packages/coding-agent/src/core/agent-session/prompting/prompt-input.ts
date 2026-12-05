/**
 * Input side of a session: prompts, steering and follow-up queues, extension commands, skill and template
 * expansion, image normalization for queued messages, and custom or user messages sent by extensions.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { ImageContent, TextContent, UserMessage } from "@nycode/ai/compat";
import { processImage } from "../../../image/image-process.ts";
import { stripInvisibleChars } from "../../../text/sanitize-invisible.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../../auth/auth-guidance.ts";
import type { InputSource } from "../../extensions/index.ts";
import { expandPromptTemplate } from "../../prompts/prompt-templates.ts";
import type { CustomMessage } from "../../session/messages.ts";
import { expandSkillTokens } from "../../skill-expansion.ts";
import type { PromptOptions, QueuedInputDisposition } from "../agent-session-types.ts";

import type { SessionState } from "../state/session-state.ts";

export class PromptInput {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Send a prompt to the agent.
	 * - Handles extension commands (registered via nycode.registerCommand) immediately, even during streaming
	 * - Expands file-based prompt templates by default
	 * - During streaming, queues via steer() or followUp() based on streamingBehavior option,
	 *   also when another prompt starts a run while this one is being prepared
	 * - Validates model and API key before sending (when not streaming)
	 * @throws Error if streaming and no streamingBehavior specified
	 * @throws Error if no model selected or no API key available (when not streaming)
	 */
	async prompt(text: string, options?: PromptOptions): Promise<void> {
		if (this.#s.isEmittingAgentSettled) {
			this.#s.deferredSettledActions.push(async () => await this.#s.session.prompt(text, options));
			return;
		}
		this.#s.idleCompaction.onUserActivity();
		const verbatim = options?.verbatim === true;
		const expandPromptTemplates = !verbatim && (options?.expandPromptTemplates ?? true);
		const preflightResult = options?.preflightResult;
		// Handle extension commands first (execute immediately, even during streaming)
		// Extension commands manage their own LLM interaction via nycode.sendMessage()
		if (expandPromptTemplates && text.startsWith("/")) {
			const handled = await this.tryExecuteExtensionCommand(text);
			if (handled) {
				// Extension command executed, no prompt to send
				preflightResult?.("handled");
				return;
			}
		}

		if (this.#s.compactionAbortController !== undefined || this.#s.branchSummaryAbortController !== undefined) {
			throw new Error(
				"Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
			);
		}

		// Reserve the context through async input hooks and auth checks so tree navigation cannot
		// start meanwhile (#9154).
		const preflightAbort = new AbortController();
		this.#s.promptPreflightAbortControllers.add(preflightAbort);
		this.#s.promptPreflightCount++;
		let prepared: { text: string; images: ImageContent[] | undefined } | undefined;
		try {
			prepared = await this.preparePrompt(text, options, preflightAbort.signal);
			if (!prepared || preflightAbort.signal.aborted) return;
			// A prompt sent while a run streams is queued into it, without requiring a model and auth.
			if (this.#s.session.isStreaming) {
				await this.queuePrompt(prepared.text, prepared.images, options);
				return;
			}
			await this.validateModelAndAuth(preflightAbort.signal);
		} finally {
			this.#s.promptPreflightAbortControllers.delete(preflightAbort);
			this.#s.promptPreflightCount--;
		}
		if (preflightAbort.signal.aborted) return;
		if (options?.source !== "extension") {
			this.#s.consecutiveThrashCompactions = 0;
		}
		// Check again: validating auth and returning from the awaits above yield, so a prompt sent in
		// the same tick may have started a run meanwhile (#12186). Starting a second run would fail in
		// agent.prompt() after before_agent_start ran and nextTurn messages were consumed. No await
		// separates this check from startRun marking the run active, so only one prompt can start.
		if (this.#s.session.isStreaming) {
			await this.queuePrompt(prepared.text, prepared.images, options);
			return;
		}
		await this.#s.run.startRun({ messageType: "user", prompt: prepared.text, images: prepared.images }, () =>
			preflightResult?.("started"),
		);
	}

	/**
	 * Run input hooks and expand skills and templates.
	 * Returns the expanded prompt, or undefined when an input handler handled it.
	 */
	async preparePrompt(
		text: string,
		options?: PromptOptions,
		signal?: AbortSignal,
	): Promise<{ text: string; images: ImageContent[] | undefined } | undefined> {
		if (signal?.aborted) return undefined;
		const verbatim = options?.verbatim === true;
		const sanitizedText = verbatim ? text : stripInvisibleChars(text);
		const expandPromptTemplates = !verbatim && (options?.expandPromptTemplates ?? true);
		const preflightResult = options?.preflightResult;

		let currentText = sanitizedText;
		let currentImages = options?.images;
		if (!verbatim) {
			// Emit input event for extension interception (before skill/template expansion)
			const processedInput = await this.runInputHandlers(
				sanitizedText,
				options?.images,
				options?.source ?? "interactive",
				this.#s.session.isStreaming ? options?.streamingBehavior : undefined,
			);
			if (signal?.aborted) return undefined;
			if (!processedInput) {
				preflightResult?.("handled");
				return undefined;
			}
			currentText = processedInput.text;
			currentImages = processedInput.images;
		}

		// Expand skill commands (/skill:name args) and prompt templates (/template args)
		let expandedText = currentText;
		if (expandPromptTemplates) {
			expandedText = this.expandSkillCommand(expandedText);
			expandedText = expandPromptTemplate(expandedText, [...this.#s.session.promptTemplates]);
		}

		return { text: expandedText, images: currentImages };
	}

	/** Throw when no model is selected or its provider has no usable auth. */
	async validateModelAndAuth(signal?: AbortSignal): Promise<void> {
		if (!this.#s.session.model) {
			throw new Error(formatNoModelSelectedMessage(this.#s.modelRuntime.getAvailableSnapshot().length > 0));
		}

		const hasConfiguredAuth =
			this.#s.modelRuntime.hasConfiguredAuth(this.#s.session.model.provider) ||
			(await this.#s.modelRuntime.checkAuth(this.#s.session.model.provider, { signal })) !== undefined;
		if (signal?.aborted) return;
		if (!hasConfiguredAuth) {
			const isOAuth = this.#s.modelRuntime.isUsingOAuth(this.#s.session.model.provider);
			if (isOAuth) {
				throw new Error(
					`Authentication failed for "${this.#s.session.model.provider}". ` +
						`Credentials may have expired or network is unavailable. ` +
						`Run '/login ${this.#s.session.model.provider}' to re-authenticate.`,
				);
			}
			throw new Error(formatNoApiKeyFoundMessage(this.#s.session.model.provider));
		}
	}

	/** Queue an expanded prompt into the active run by its streamingBehavior; throws without one. */
	async queuePrompt(
		text: string,
		images: ImageContent[] | undefined,
		options: PromptOptions | undefined,
	): Promise<void> {
		if (!options?.streamingBehavior) {
			throw new Error(
				"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
			);
		}
		if (options.streamingBehavior === "followUp") {
			await this.queueFollowUp(text, images);
		} else {
			await this.queueSteer(text, images);
		}
		options.preflightResult?.("queued");
	}

	/**
	 * Try to execute an extension command. Returns true if command was found and executed.
	 */
	async tryExecuteExtensionCommand(text: string): Promise<boolean> {
		// Parse command name and args
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);

		const command = this.#s.extensionRunner.getCommand(commandName);
		if (!command) return false;

		// Get command context from extension runner (includes session control methods)
		const ctx = this.#s.extensionRunner.createCommandContext();

		try {
			await command.handler(args, ctx);
			return true;
		} catch (err) {
			// Emit error via extension runner
			this.#s.extensionRunner.emitError({
				extensionPath: `command:${commandName}`,
				event: "command",
				error: err instanceof Error ? err.message : String(err),
			});
			return true;
		}
	}

	/**
	 * Expand `/skill:<name>` tokens anywhere in the text to their full content.
	 * Unknown or non-user-invocable skills stay as typed; read errors emit via the extension runner.
	 */
	expandSkillCommand(text: string): string {
		return expandSkillTokens(text, this.#s.session.resourceLoader.getSkills().skills, (extensionPath, error) =>
			this.#s.extensionRunner.emitError({ extensionPath, event: "skill_expansion", error }),
		);
	}

	async queueUserInput(
		text: string,
		images: ImageContent[] | undefined,
		behavior: "steer" | "followUp",
		source: InputSource,
	): Promise<QueuedInputDisposition> {
		this.#s.idleCompaction.onUserActivity();
		if (text.startsWith("/")) {
			this.throwIfExtensionCommand(text);
		}

		const processedInput = await this.runInputHandlers(
			text,
			images,
			source,
			this.#s.session.isStreaming ? behavior : undefined,
		);
		if (!processedInput) return "handled";

		let expandedText = this.expandSkillCommand(processedInput.text);
		expandedText = expandPromptTemplate(expandedText, [...this.#s.session.promptTemplates]);

		if (behavior === "steer") {
			await this.queueSteer(expandedText, processedInput.images);
		} else {
			await this.queueFollowUp(expandedText, processedInput.images);
		}
		return "queued";
	}

	/**
	 * Queue a steering message while the agent is running.
	 * Delivered after the current assistant turn finishes executing its tool calls,
	 * before the next LLM call.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @param options Input source; defaults to interactive
	 * @throws Error if text is an extension command
	 */
	async steer(
		text: string,
		images?: ImageContent[],
		options?: { source?: InputSource },
	): Promise<QueuedInputDisposition> {
		return this.queueUserInput(text, images, "steer", options?.source ?? "interactive");
	}

	/**
	 * Queue a follow-up message to be processed after the agent finishes.
	 * Delivered only when agent has no more tool calls or steering messages.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @param options Input source; defaults to interactive
	 * @throws Error if text is an extension command
	 */
	async followUp(
		text: string,
		images?: ImageContent[],
		options?: { source?: InputSource },
	): Promise<QueuedInputDisposition> {
		return this.queueUserInput(text, images, "followUp", options?.source ?? "interactive");
	}

	/**
	 * Internal: Queue a steering message (already expanded, no extension command check).
	 */
	async queueSteer(text: string, images?: ImageContent[]): Promise<void> {
		this.#s.steeringMessages.push(text);
		this.#s.dispatch.emitQueueUpdate();
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		const message: AgentMessage = { role: "user", content, timestamp: Date.now() };
		if (images?.length) this.#s.queuedMessagesWithImages.add(message);
		this.#s.agent.steer(message);
	}

	/**
	 * Internal: Queue a follow-up message (already expanded, no extension command check).
	 */
	async queueFollowUp(text: string, images?: ImageContent[]): Promise<void> {
		this.#s.followUpMessages.push(text);
		this.#s.dispatch.emitQueueUpdate();
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		const message: AgentMessage = { role: "user", content, timestamp: Date.now() };
		if (images?.length) this.#s.queuedMessagesWithImages.add(message);
		this.#s.agent.followUp(message);
	}

	/** Replace a queued user message's images in place with normalized ones, appending hints to its text. */
	async normalizeQueuedMessageImages(message: UserMessage): Promise<void> {
		if (typeof message.content === "string") return;
		const [first, ...rest] = message.content;
		if (first?.type !== "text") return;
		const images = rest.filter((block): block is ImageContent => block.type === "image");
		const normalized = await this.normalizePromptImages(images);
		const text = normalized.hints.length > 0 ? `${first.text}\n\n${normalized.hints.join("\n")}` : first.text;
		message.content = [
			{ type: "text", text },
			...rest.filter((block) => block.type !== "image"),
			...normalized.images,
		];
	}

	/**
	 * Throw an error if the text is an extension command.
	 */
	throwIfExtensionCommand(text: string): void {
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const command = this.#s.extensionRunner.getCommand(commandName);

		if (command) {
			throw new Error(
				`Extension command "/${commandName}" cannot be queued. Use prompt() or execute the command when not streaming.`,
			);
		}
	}

	async runInputHandlers(
		text: string,
		images: ImageContent[] | undefined,
		source: InputSource,
		streamingBehavior?: "steer" | "followUp",
	): Promise<{ text: string; images: ImageContent[] | undefined } | undefined> {
		if (!this.#s.extensionRunner.hasHandlers("input")) {
			return { text, images };
		}

		const inputResult = await this.#s.extensionRunner.emitInput(text, images, source, streamingBehavior);
		if (inputResult.action === "handled") {
			return undefined;
		}
		if (inputResult.action === "transform") {
			return { text: inputResult.text, images: inputResult.images ?? images };
		}
		return { text, images };
	}

	async normalizePromptImages(
		images: ImageContent[] | undefined,
	): Promise<{ images: ImageContent[]; hints: string[] }> {
		if (!images) return { images: [], hints: [] };

		const normalizedImages: ImageContent[] = [];
		const hints: string[] = [];
		for (const image of images) {
			const processed = await processImage(Buffer.from(image.data, "base64"), image.mimeType, {
				autoResizeImages: this.#s.settingsManager.getImageAutoResize(),
				resizeOptions: this.#s.models.limitsModel()?.inputLimits?.images?.resize,
			});
			if (!processed.ok) {
				hints.push(processed.message);
				continue;
			}
			normalizedImages.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
			hints.push(...processed.hints);
		}
		return { images: normalizedImages, hints };
	}

	/**
	 * Send a custom message to the session. Creates a CustomMessageEntry.
	 *
	 * Handles four cases:
	 * - Streaming: queues message, processed when loop pulls from queue
	 * - Streaming + triggerTurn false: appended to state/session once the current turn ends
	 * - Not streaming + triggerTurn: appends to state/session, starts new turn
	 * - Not streaming + no trigger: appends to state/session, no turn
	 *
	 * @param message Custom message with customType, content, display, details
	 * @param options.triggerTurn If true and not streaming, triggers a new LLM turn
	 * @param options.deliverAs Delivery mode: "steer", "followUp", or "nextTurn"
	 */
	async sendCustomMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): Promise<void> {
		const appMessage = {
			role: "custom" as const,
			customType: message.customType,
			// Untyped extensions can pass null/missing content; normalize at ingestion.
			content: message.content ?? [],
			display: message.display,
			details: message.details,
			timestamp: Date.now(),
		} satisfies CustomMessage<T>;
		if (options?.deliverAs === "nextTurn") {
			this.#s.pendingNextTurnMessages.push(appMessage);
		} else if (this.#s.session.isStreaming && options?.triggerTurn !== false) {
			if (options?.deliverAs === "followUp") {
				this.#s.agent.followUp(appMessage);
			} else {
				this.#s.agent.steer(appMessage);
			}
		} else if (options?.triggerTurn) {
			if (this.#s.isEmittingAgentSettled) {
				this.#s.deferredSettledActions.push(async () => await this.#s.session.sendCustomMessage(message, options));
				return;
			}
			await this.#s.run.startRun({ messageType: "custom", message: appMessage });
		} else if (this.#s.session.isStreaming) {
			// Appending now would put the message between an assistant tool call and its
			// result, which providers that validate message order reject on replay. Defer
			// to the end of the turn. Nothing is emitted yet: message events must not
			// describe messages the session tree does not contain.
			this.#s.pendingCustomMessages.push(appMessage);
		} else {
			this.appendCustomMessage(appMessage);
		}
	}

	appendCustomMessage(appMessage: CustomMessage): void {
		this.#s.sessionManager.appendCustomMessageEntry(
			appMessage.customType,
			appMessage.content,
			appMessage.display,
			appMessage.details,
		);
		this.#s.transcript.refreshFinalizedContext();
		this.#s.dispatch.emit({ type: "message_start", message: appMessage });
		this.#s.dispatch.emit({ type: "message_end", message: appMessage });
	}

	/**
	 * Append custom messages queued while the agent was running.
	 * Called once the current turn's tool results are in agent state and session history.
	 */
	flushPendingCustomMessages(): void {
		if (this.#s.pendingCustomMessages.length === 0) return;

		const pending = this.#s.pendingCustomMessages;
		this.#s.pendingCustomMessages = [];
		for (const appMessage of pending) {
			this.appendCustomMessage(appMessage);
		}
	}

	/**
	 * Send a user message to the agent. Always triggers a turn.
	 * When the agent is streaming, use deliverAs to specify how to queue the message.
	 *
	 * @param content User message content (string or content array)
	 * @param options.deliverAs Delivery mode when streaming: "steer" or "followUp"
	 * @param options.expandPromptTemplates Whether to dispatch extension commands and expand skill commands and prompt templates. Default: false.
	 */
	async sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
	): Promise<void> {
		// Normalize content to text string + optional images
		let text: string;
		let images: ImageContent[] | undefined;

		if (typeof content === "string") {
			text = content;
		} else {
			const textParts: string[] = [];
			images = [];
			for (const part of content) {
				if (part.type === "text") {
					textParts.push(part.text);
				} else {
					images.push(part);
				}
			}
			text = textParts.join("\n");
			if (images.length === 0) images = undefined;
		}

		await this.#s.session.prompt(text, {
			expandPromptTemplates: options?.expandPromptTemplates ?? false,
			streamingBehavior: options?.deliverAs,
			images,
			source: "extension",
		});
	}

	/**
	 * Clear all queued messages and return them.
	 * Useful for restoring to editor when user aborts.
	 * @returns Object with steering and followUp arrays
	 */
	clearQueue(): { steering: string[]; followUp: string[] } {
		const steering = [...this.#s.steeringMessages];
		const followUp = [...this.#s.followUpMessages];
		this.#s.steeringMessages = [];
		this.#s.followUpMessages = [];
		this.#s.agent.clearAllQueues();
		this.#s.dispatch.emitQueueUpdate();
		return { steering, followUp };
	}

	syncQueueModesFromSettings(): void {
		this.#s.agent.steeringMode = this.#s.settingsManager.getSteeringMode();
		this.#s.agent.followUpMode = this.#s.settingsManager.getFollowUpMode();
	}

	/**
	 * Set steering message mode.
	 * Saves to settings.
	 */
	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.#s.agent.steeringMode = mode;
		this.#s.settingsManager.setSteeringMode(mode);
	}

	/**
	 * Set follow-up message mode.
	 * Saves to settings.
	 */
	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.#s.agent.followUpMode = mode;
		this.#s.settingsManager.setFollowUpMode(mode);
	}
}
