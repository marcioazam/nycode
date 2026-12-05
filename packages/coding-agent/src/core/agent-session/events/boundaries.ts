/**
 * Turn and settle boundaries: `turn_end` and `agent_before_settle` handlers may append session entries or ask the
 * run to continue; the previews and commits of those drafts live here.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { AssistantMessage, ToolResultMessage } from "@nycode/ai/compat";
import { estimateProjectedContextTokens } from "../../compaction/index.ts";
import type { BoundaryContextPreview, SessionBoundaryDraft } from "../../extensions/index.ts";
import { convertToLlm } from "../../session/messages.ts";
import { type SessionEntry, SessionManager } from "../../session/session-manager.ts";

import type { SessionState } from "../state/session-state.ts";

export class Boundaries {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	async dispatchTurnEndBoundary(message: AssistantMessage, toolResults: ToolResultMessage[]): Promise<boolean> {
		this.#s.lastActivityOutcome =
			message.stopReason === "aborted" ? "aborted" : message.stopReason === "error" ? "error" : "completed";
		if (toolResults.length > 0) this.#s.autoCompactBreaker.recordToolTurn();
		const messageEntryId = this.#s.transcript.findPersistedMessageEntryId(message);
		if (!this.#s.extensionRunner.hasHandlers("turn_end")) return false;
		if (!messageEntryId) {
			this.#s.extensionRunner.emitError({
				extensionPath: "<boundary>",
				event: "turn_end",
				error: "turn_end could not resolve the persisted assistant entry ID",
			});
			return false;
		}
		const toolResultEntryIds = toolResults.flatMap((result) => {
			const entryId = this.#s.transcript.findPersistedMessageEntryId(result);
			return entryId ? [entryId] : [];
		});
		const boundary = await this.#s.extensionRunner.emitBoundary(
			{
				type: "turn_end",
				turnIndex: this.#s.turnIndex,
				message,
				toolResults,
				messageEntryId,
				toolResultEntryIds,
				outcome: this.#s.lastActivityOutcome,
			},
			(entries) => this.buildBoundaryContext(entries, "turn_end"),
		);
		this.commitBoundaryDrafts(boundary.entries);
		if (boundary.continue && !this.buildBoundaryContext([], "turn_end").canContinue) {
			this.reportInvalidBoundaryContinuation("turn_end");
			return false;
		}
		return boundary.continue;
	}

	applyBoundaryDrafts(manager: SessionManager, drafts: SessionBoundaryDraft[]): SessionEntry[] {
		const appended: SessionEntry[] = [];
		for (const draft of drafts) {
			let entryId: string;
			switch (draft.type) {
				case "custom":
					entryId = manager.appendCustomEntry(draft.customType, draft.data);
					break;
				case "custom_message":
					entryId = manager.appendCustomMessageEntry(
						draft.customType,
						draft.content,
						draft.display,
						draft.details,
					);
					break;
				case "context_edit":
					entryId = manager.appendContextEdit(draft.targetId, draft.replacement);
					break;
				case "compaction": {
					const tokensBefore = estimateProjectedContextTokens(
						manager.buildSessionProjection(),
						manager.getBranch(),
					).tokens;
					entryId = manager.appendCompaction(
						draft.summary,
						draft.firstKeptEntryId,
						tokensBefore,
						draft.details,
						true,
						draft.usage,
					);
					break;
				}
			}
			const entry = manager.getEntry(entryId);
			if (entry) appended.push(entry);
		}
		return appended;
	}

	createBoundaryPreviewManager(drafts: SessionBoundaryDraft[]): SessionManager {
		const header = this.#s.sessionManager.getHeader();
		if (!header) throw new Error("Session header is missing");
		const manager = SessionManager.inMemory(this.#s.cwd, undefined, [header, ...this.#s.sessionManager.getBranch()]);
		this.applyBoundaryDrafts(manager, drafts);
		return manager;
	}

	getPendingBoundaryMessages(): AgentMessage[] {
		return [...this.#s.agent.peekQueuedMessages(), ...this.#s.pendingCustomMessages];
	}

	buildBoundaryContext(
		drafts: SessionBoundaryDraft[],
		boundary: "turn_end" | "agent_before_settle",
	): BoundaryContextPreview {
		const projection = this.createBoundaryPreviewManager(drafts).buildSessionProjection();
		const pendingMessages = this.getPendingBoundaryMessages();
		const llmMessages = convertToLlm(projection.messages);
		const finalRole = llmMessages[llmMessages.length - 1]?.role;
		const hasNonSystemContext = llmMessages.some((message) => message.role !== "system");
		const contextCanContinue = hasNonSystemContext && finalRole !== "assistant";
		const pendingCustomContext = this.#s.pendingCustomMessages.length > 0;
		return {
			contextEntries: projection.entries,
			contextMessages: projection.messages,
			llmMessages,
			pendingMessages,
			canContinue:
				contextCanContinue ||
				pendingCustomContext ||
				(boundary === "turn_end"
					? this.#s.agent.hasQueuedMessages()
					: finalRole === "assistant" && this.#s.agent.hasQueuedMessages()),
		};
	}

	commitBoundaryDrafts(drafts: SessionBoundaryDraft[]): void {
		const appended = this.applyBoundaryDrafts(this.#s.sessionManager, drafts);
		this.#s.transcript.refreshFinalizedContext();
		for (const entry of appended) this.#s.dispatch.emit({ type: "entry_appended", entry });
	}

	reportInvalidBoundaryContinuation(event: "turn_end" | "agent_before_settle"): void {
		this.#s.extensionRunner.emitError({
			extensionPath: "<boundary>",
			event,
			error: `${event} requested continuation without runnable model context`,
		});
	}

	async runBeforeSettleBoundary(): Promise<boolean> {
		if (!this.#s.extensionRunner.hasHandlers("agent_before_settle")) return this.#s.agent.hasQueuedMessages();
		this.#s.isBeforeSettle = true;
		this.#s.abortDuringBeforeSettle = false;
		try {
			const result = await this.#s.extensionRunner.emitBoundary(
				{ type: "agent_before_settle", outcome: this.#s.lastActivityOutcome },
				(entries) => this.buildBoundaryContext(entries, "agent_before_settle"),
			);
			this.commitBoundaryDrafts(result.entries);
			this.#s.input.flushPendingCustomMessages();
			const finalContext = this.buildBoundaryContext([], "agent_before_settle");
			if (this.#s.abortDuringBeforeSettle) return false;
			const shouldContinue = result.continue || this.#s.agent.hasQueuedMessages();
			if (shouldContinue && !finalContext.canContinue) {
				if (result.continue) this.reportInvalidBoundaryContinuation("agent_before_settle");
				return false;
			}
			return shouldContinue;
		} finally {
			this.#s.isBeforeSettle = false;
		}
	}
}
