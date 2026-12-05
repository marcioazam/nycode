// Host action implementations behind nycode.* and ctx.*.

import type { AgentTool, AgentToolCallOutcome, ThinkingLevel } from "@nycode/agent-core";
import type { AssistantMessage, ImageContent, Model, TextContent } from "@nycode/ai";
import type { ScopedModel } from "../../../models/model-resolver.ts";
import type { BuildSystemPromptOptions } from "../../../prompts/system-prompt.ts";
import type { SlashCommandInfo } from "../../../resources/slash-commands.ts";
import type { CustomMessage } from "../../../session/messages.ts";
import type { SessionManager, UsageEntry } from "../../../session/session-manager.ts";
import type { Settings } from "../../../settings/settings-manager.ts";
import type { CompactOptions, ContextUsage, ExecuteToolOptions, ReplacedSessionContext } from "../context.ts";
import type { ToolInfo } from "../tool-definition.ts";

export type SendMessageHandler = <T = unknown>(
	message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
	options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
) => void;

export type SendUserMessageHandler = (
	content: string | (TextContent | ImageContent)[],
	options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
) => void;

export type AppendEntryHandler = <T = unknown>(customType: string, data?: T) => void;

/** Usage recorded with `nycode.appendUsage()`: `kind` names its source (e.g. "subagent"), `note` qualifies it. */
export type UsageRecord = Pick<UsageEntry, "kind" | "provider" | "model" | "usage" | "note">;

export type AppendUsageHandler = (record: UsageRecord) => void;

export type SetSessionNameHandler = (name: string, options?: { source?: "auto" | "user" }) => void;

export type GetSessionNameHandler = () => string | undefined;

export type GetActiveToolsHandler = () => string[];

export type GetAllToolsHandler = () => ToolInfo[];

export type GetSettingsHandler = () => Settings;

export type GetCommandsHandler = () => SlashCommandInfo[];

export type SetActiveToolsHandler = (toolNames: string[]) => void;

export type RefreshToolsHandler = () => void;

// `any`: the API type of a model is chosen by the provider; extensions accept every model.
export type SetModelHandler = (model: Model<any>) => Promise<boolean>;

export type GetThinkingLevelHandler = () => ThinkingLevel;

export type SetThinkingLevelHandler = (level: ThinkingLevel) => void;

export type SetLabelHandler = (entryId: string, label: string | undefined) => void;

/**
 * Action implementations for Nycode.* API methods.
 * Provided to runner.initialize(), copied into the shared runtime.
 */
export interface ExtensionActions {
	sendMessage: SendMessageHandler;
	sendUserMessage: SendUserMessageHandler;
	appendEntry: AppendEntryHandler;
	appendUsage: AppendUsageHandler;
	setSessionName: SetSessionNameHandler;
	getSessionName: GetSessionNameHandler;
	setLabel: SetLabelHandler;
	getActiveTools: GetActiveToolsHandler;
	getAllTools: GetAllToolsHandler;
	getSettings: GetSettingsHandler;
	setActiveTools: SetActiveToolsHandler;
	refreshTools: RefreshToolsHandler;
	getCommands: GetCommandsHandler;
	setModel: SetModelHandler;
	getThinkingLevel: GetThinkingLevelHandler;
	setThinkingLevel: SetThinkingLevelHandler;
}

/**
 * Actions for ExtensionContext (ctx.* in event handlers).
 * Required by all modes.
 */
export interface ExtensionContextActions {
	// `any`: the API type of a model is chosen by the provider; extensions accept every model.
	getModel: () => Model<any> | undefined;
	getScopedModels: () => readonly ScopedModel[];
	isIdle: () => boolean;
	isProjectTrusted: () => boolean;
	getSignal: () => AbortSignal | undefined;
	abort: () => void;
	hasPendingMessages: () => boolean;
	shutdown: () => void;
	getContextUsage: () => ContextUsage | undefined;
	compact: (options?: CompactOptions) => void;
	getSystemPrompt: () => string;
	getSystemPromptOptions?: () => BuildSystemPromptOptions;
	/** Backs `ExtensionToolContext.executeTool()`. Without it, nested calls fail. */
	executeTool?: (
		callerId: string,
		name: string,
		args: unknown,
		options: ExecuteToolOptions,
	) => Promise<AgentToolCallOutcome>;
	/** Backs `ExtensionToolContext.tools`. */
	getCallableTools?: () => readonly AgentTool[];
	/** Backs `ExtensionCommandContext.completeSideQuestion()`. */
	completeSideQuestion?: (question: string, options?: { signal?: AbortSignal }) => Promise<AssistantMessage>;
}

/**
 * Actions for ExtensionCommandContext (ctx.* in command handlers).
 * Only needed for interactive mode where extension commands are invokable.
 */
export interface ExtensionCommandContextActions {
	waitForIdle: () => Promise<void>;
	newSession: (options?: {
		parentSession?: string;
		setup?: (sessionManager: SessionManager) => Promise<void>;
		withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
	}) => Promise<{ cancelled: boolean }>;
	fork: (
		entryId: string,
		options?: { position?: "before" | "at"; withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
	) => Promise<{ cancelled: boolean }>;
	navigateTree: (
		targetId: string,
		options?: { summarize?: boolean; customInstructions?: string; replaceInstructions?: boolean; label?: string },
	) => Promise<{ cancelled: boolean }>;
	switchSession: (
		sessionPath: string,
		options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
	) => Promise<{ cancelled: boolean }>;
	reload: () => Promise<void>;
}
