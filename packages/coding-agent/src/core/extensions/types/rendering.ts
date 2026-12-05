// Message, entry and Markdown renderers an extension registers.

import type { Component } from "@nycode/tui";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import type { CustomMessage } from "../../session/messages.ts";
import type { CustomEntry } from "../../session/session-manager.ts";
import type { KeybindingHints } from "./ui-context.ts";

// ============================================================================
// Message and Entry Rendering
// ============================================================================

export interface MessageRenderOptions extends KeybindingHints {
	expanded: boolean;
	/** Horizontal padding configured by the outputPad setting. */
	outputPad: number;
}

/**
 * Markdown surface a transformer runs on.
 * - `user`, `assistant`, `assistant-thinking`: transcript messages (the default types of a transformer)
 * - `custom`: custom messages without a custom renderer, and expanded skill blocks (their content, without Nycode's header)
 * - `summary`: expanded branch and compaction summaries (the summary, without Nycode's header)
 * - `changelog`: Nycode's changelog ("What's New" and `/changelog`), the "Extension Updates" notice, and the release note of
 *   the "Update Available" notice
 */
export type MarkdownMessageType = "user" | "assistant" | "assistant-thinking" | "custom" | "summary" | "changelog";

export interface MarkdownTransformContext {
	messageType: MarkdownMessageType;
	isStreaming: boolean;
	availableWidth: number;
	/** Persisted session-entry id. Undefined for live messages or live rendering; available when rendering from persisted session entries. */
	messageId?: string;
	/** Persisted session-entry ISO timestamp. Undefined for live messages or live rendering; available when rendering from persisted session entries. */
	timestamp?: string;
}

export type MarkdownTransformer = (markdown: string, context: MarkdownTransformContext) => string;

export interface MarkdownTransformerOptions {
	/** Surfaces the transformer runs on. Default: `["user", "assistant", "assistant-thinking"]`. */
	messageTypes?: readonly MarkdownMessageType[];
}

/** A registered Markdown transformer and the surfaces it runs on. */
export interface MarkdownTransformerRegistration {
	transformer: MarkdownTransformer;
	messageTypes: ReadonlySet<MarkdownMessageType>;
}

export interface EntryRenderOptions extends KeybindingHints {
	expanded: boolean;
}

export type MessageRenderer<T = unknown> = (
	message: CustomMessage<T>,
	options: MessageRenderOptions,
	theme: Theme,
) => Component | undefined;

export type EntryRenderer<T = unknown> = (
	entry: CustomEntry<T>,
	options: EntryRenderOptions,
	theme: Theme,
) => Component | undefined;
