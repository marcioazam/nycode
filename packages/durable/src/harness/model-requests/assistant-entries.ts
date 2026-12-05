// How assistant entries reach the transcript: every built-in writer goes through here, so the usage ledger stays complete.

import type { AssistantMessage } from "@nycode/ai";
import type { Draft } from "@nycode/chord/delta";
import { copyJson } from "@nycode/chord/json";
import { AssistantEntry } from "../../definitions/entries.ts";
import type { Tx } from "../../session-types.ts";
import type { ConversationId, TypedEntry } from "../../types.ts";
import type { LiveState } from "../documents/live.ts";
import { recordUsage } from "../documents/usage.ts";

/**
 * Append a provider result and add its usage to `nycode.usage` in the same commit.
 * REMINDER: every built-in writer of assistant entries goes through here, so the usage ledger stays complete.
 */
export async function appendAssistant(
	tx: Tx,
	conversationId: ConversationId,
	message: AssistantMessage,
): Promise<TypedEntry<never>> {
	await recordUsage(tx, conversationId, "models", `${message.provider}/${message.model}`, message.usage);
	return tx.appendEntry(AssistantEntry, conversationId, { model: [message] });
}

/**
 * Append a committed partial left by an interrupted, aborted, faulted, or orphaned attempt as an aborted assistant
 * entry; the caller replaces or removes `generation`.
 */
export async function convertPartial(tx: Tx, live: Draft<LiveState>, conversationId: ConversationId): Promise<void> {
	const partial = live.generation?.message;
	if (partial === undefined) return;
	const message = copyJson(partial) as unknown as AssistantMessage;
	await appendAssistant(tx, conversationId, { ...message, stopReason: "aborted" });
}
