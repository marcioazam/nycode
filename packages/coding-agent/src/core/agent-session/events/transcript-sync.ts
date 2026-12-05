/**
 * Lookups and edits between agent state and the session file: persisted entry ids of messages, the finalized
 * context refresh, and the persistent omission of failed attempts.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { AssistantMessage } from "@nycode/ai/compat";

import type { SessionState } from "../state/session-state.ts";

export class TranscriptSync {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	refreshFinalizedContext(): void {
		const projection = this.#s.sessionManager.buildSessionProjection();
		for (const entry of projection.entries) {
			for (const message of entry.messages) this.#s.entryIdsByMessage.set(message, entry.sourceEntry.id);
		}
		this.#s.agent.state.messages = projection.messages;
	}

	findPersistedMessageEntryId(message: AgentMessage): string | undefined {
		const mapped = this.#s.entryIdsByMessage.get(message);
		if (mapped) return mapped;
		for (const entry of [...this.#s.sessionManager.getBranch()].reverse()) {
			if (entry.type === "message" && entry.message === message) return entry.id;
		}

		const messageIndex = this.#s.agent.state.messages.indexOf(message);
		if (messageIndex < 0) return undefined;
		const projection = this.#s.sessionManager.buildSessionProjection();
		let projectedIndex = 0;
		for (const entry of projection.entries) {
			for (let i = 0; i < entry.messages.length; i++) {
				if (projectedIndex === messageIndex) {
					this.#s.entryIdsByMessage.set(message, entry.sourceEntry.id);
					return entry.sourceEntry.id;
				}
				projectedIndex++;
			}
		}
		return undefined;
	}

	/**
	 * Persistently omit a failed attempt and its tool results from model context. Results are
	 * found in the projected context, so the pair stays together whether the attempt comes from
	 * the current run or a resumed session. An unpaired result fails the next request (#11227).
	 */
	omitRecoveryAttempt(message: AssistantMessage): void {
		const toolCallIds = new Set(message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])));
		// A context edit replaces the projected copy, so match it by source entry as well.
		const entryId = this.findPersistedMessageEntryId(message);
		const messages = this.#s.agent.state.messages;
		const index = messages.findIndex(
			(m) => m === message || (entryId !== undefined && this.#s.entryIdsByMessage.get(m) === entryId),
		);
		const toolResults: AgentMessage[] = [];
		for (const m of index < 0 ? [] : messages.slice(index + 1)) {
			if (m.role === "assistant") break;
			if (m.role === "toolResult" && toolCallIds.has(m.toolCallId)) toolResults.push(m);
		}
		const targets = [message, ...toolResults];
		const targetIds = targets.map((target) => this.findPersistedMessageEntryId(target));
		const unresolvedProjectedTarget = targets.some(
			(target, index) => targetIds[index] === undefined && this.#s.agent.state.messages.includes(target),
		);
		if (unresolvedProjectedTarget) {
			throw new Error("Cannot persist recovery omission because a projected message has no source entry");
		}
		for (const targetId of targetIds) {
			if (!targetId) continue;
			const editId = this.#s.sessionManager.appendContextEdit(targetId, null);
			const entry = this.#s.sessionManager.getEntry(editId);
			if (entry) this.#s.dispatch.emit({ type: "entry_appended", entry });
		}
		this.refreshFinalizedContext();
	}

	/** Find the last assistant message in agent state (including aborted ones) */
	findLastAssistantMessage(): AssistantMessage | undefined {
		const messages = this.#s.agent.state.messages;
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role === "assistant") {
				return msg as AssistantMessage;
			}
		}
		return undefined;
	}

	/** Refresh the public finalized transcript from the canonical session projection. */
	refreshContext(): void {
		this.refreshFinalizedContext();
	}
}
