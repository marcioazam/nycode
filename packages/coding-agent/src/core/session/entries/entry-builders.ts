import type { AgentMessage } from "@nycode/agent-core";
import type { ImageContent, SystemMessage, TextContent, Usage } from "@nycode/ai";
import type { PrRef } from "../../worktree/pr-ref.ts";
import type {
	BranchSummaryEntry,
	CompactionEntry,
	ContextEditEntry,
	CustomEntry,
	CustomMessageEntry,
	LabelEntry,
	ModelChangeEntry,
	SessionEntry,
	SessionHeader,
	SessionInfoEntry,
	SessionMessageEntry,
	SessionNameSource,
	ThinkingLevelChangeEntry,
	UsageEntry,
} from "./entry-types.ts";
import { CURRENT_SESSION_VERSION } from "./entry-types.ts";

/**
 * Fields every new entry shares. Each builder spreads it right after its literal fields, so the key order of the
 * persisted JSON stays what older versions wrote (custom entries put `customType` before the base fields, the rest
 * put `type` first).
 */
export interface NewEntryBase {
	id: string;
	parentId: string | null;
	timestamp: string;
}

export function messageEntry(base: NewEntryBase, message: AgentMessage): SessionMessageEntry {
	return { type: "message", ...base, message };
}

export function thinkingLevelEntry(base: NewEntryBase, thinkingLevel: string): ThinkingLevelChangeEntry {
	return { type: "thinking_level_change", ...base, thinkingLevel };
}

export function modelChangeEntry(base: NewEntryBase, provider: string, modelId: string): ModelChangeEntry {
	return { type: "model_change", ...base, provider, modelId };
}

export function usageEntry(
	base: NewEntryBase,
	kind: string,
	provider: string,
	model: string,
	usage: Usage,
	note?: string,
): UsageEntry {
	return { type: "usage", ...base, kind, provider, model, usage, ...(note ? { note } : {}) };
}

export function compactionEntry<T>(
	base: NewEntryBase,
	summary: string,
	firstKeptEntryId: string | null,
	tokensBefore: number,
	extras: { details?: T | undefined; fromHook?: boolean | undefined; usage?: Usage | undefined },
	systemMessage: SystemMessage | undefined,
): CompactionEntry<T> {
	const { details, usage, fromHook } = extras;
	return {
		type: "compaction",
		...base,
		summary,
		firstKeptEntryId: firstKeptEntryId ?? base.id,
		tokensBefore,
		...(details !== undefined ? { details } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(fromHook !== undefined ? { fromHook } : {}),
		...(systemMessage ? { systemMessage: { ...systemMessage, timestamp: new Date(base.timestamp).getTime() } } : {}),
	};
}

export function customEntry(base: NewEntryBase, customType: string, data?: unknown): CustomEntry {
	return { type: "custom", customType, data, ...base };
}

export function sessionInfoEntry(base: NewEntryBase, name: string, source?: SessionNameSource): SessionInfoEntry {
	return { type: "session_info", ...base, name, ...(source ? { source } : {}) };
}

export function prRefEntry(base: NewEntryBase, currentName: string | undefined, prRef: PrRef): SessionInfoEntry {
	return { type: "session_info", ...base, ...(currentName !== undefined ? { name: currentName } : {}), prRef };
}

export function customMessageEntry<T>(
	base: NewEntryBase,
	customType: string,
	content: string | (TextContent | ImageContent)[],
	display: boolean,
	details?: T,
): CustomMessageEntry<T> {
	return {
		type: "custom_message",
		customType,
		content,
		display,
		...(details !== undefined ? { details } : {}),
		...base,
	};
}

export function labelEntry(base: NewEntryBase, targetId: string, label: string | undefined): LabelEntry {
	return { type: "label", ...base, targetId, label };
}

export function branchSummaryEntry(
	base: NewEntryBase,
	fromId: string,
	summary: string,
	extras: { details?: unknown; fromHook?: boolean | undefined; usage?: Usage | undefined },
): BranchSummaryEntry {
	const { details, usage, fromHook } = extras;
	return {
		type: "branch_summary",
		...base,
		fromId,
		summary,
		...(details !== undefined ? { details } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(fromHook !== undefined ? { fromHook } : {}),
	};
}

/** Reject a replacement that is neither null nor an object with string/array content (extension input). */
export function assertContextEditReplacement(replacement: ContextEditEntry["replacement"]): void {
	if (
		replacement !== null &&
		(typeof replacement !== "object" ||
			!("content" in replacement) ||
			(typeof replacement.content !== "string" && !Array.isArray(replacement.content)))
	) {
		throw new Error("Context edit replacement must be null or contain string/array content");
	}
}

/**
 * The replacement a context edit of `target` stores: assistant and tool-result content is always blocks, so a string
 * becomes one text block. Throws when `target` contributes no editable model content.
 */
export function normalizeContextEdit(
	target: SessionEntry,
	replacement: ContextEditEntry["replacement"],
): ContextEditEntry["replacement"] {
	const editable =
		target.type === "custom_message" ||
		(target.type === "message" &&
			(target.message.role === "user" ||
				target.message.role === "assistant" ||
				target.message.role === "toolResult"));
	if (!editable) throw new Error(`Entry ${target.id} does not contribute editable model content`);
	const targetRole = target.type === "message" ? target.message.role : "custom";
	return replacement !== null &&
		(targetRole === "assistant" || targetRole === "toolResult") &&
		typeof replacement.content === "string"
		? { content: [{ type: "text" as const, text: replacement.content }] }
		: replacement;
}

export function contextEditEntry(
	base: NewEntryBase,
	targetId: string,
	replacement: ContextEditEntry["replacement"],
): ContextEditEntry {
	return { type: "context_edit", ...base, targetId, replacement };
}

/** The header of a new session file, in the current format. */
export function sessionHeader(fields: {
	id: string;
	timestamp: string;
	cwd: string;
	parentSession?: string | undefined;
	prRef?: PrRef | undefined;
}): SessionHeader {
	const { id, timestamp, cwd, parentSession, prRef } = fields;
	return {
		type: "session",
		version: CURRENT_SESSION_VERSION,
		id,
		timestamp,
		cwd,
		...(parentSession !== undefined ? { parentSession } : {}),
		...(prRef ? { prRef } : {}),
	};
}
