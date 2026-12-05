/**
 * Cut-point detection over raw session entries: where a compaction may start keeping context.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { type SessionEntry, sessionEntryToContextMessages } from "../../session/session-manager.ts";
import { estimateTokens } from "../estimation/message-tokens.ts";

export interface CutPointResult {
	/** Index of first entry to keep */
	firstKeptEntryIndex: number;
	/** Index of user message that starts the turn being split, or -1 if not splitting */
	turnStartIndex: number;
	/** Whether this cut splits a turn (cut point is not a user message) */
	isSplitTurn: boolean;
}

/** The item at an index that the caller has already proved to be in range; a miss is an internal error. */
export function itemAt<T>(items: readonly T[], index: number): T {
	const item = items[index];
	if (item === undefined) throw new Error(`compaction cut point: no item at index ${index} of ${items.length}`);
	return item;
}

/** A message a compaction may start keeping from. Tool results and system messages never qualify. */
export function isCutPointMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "assistant":
		case "bashExecution":
		case "custom":
		case "branchSummary":
		case "compactionSummary":
			return true;
		case "toolResult":
		case "system":
			return false;
	}
}

/** A message that opens a turn (assistant messages, tool results, and system messages do not). */
export function isTurnStartMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "bashExecution":
		case "custom":
		case "branchSummary":
		case "compactionSummary":
			return true;
		case "assistant":
		case "toolResult":
		case "system":
			return false;
	}
}

/**
 * The closest cut point at or after `index`. When none follows (trailing tool results exceed the budget by
 * themselves), the last one: it keeps the preceding assistant tool call instead of falling back to the first message.
 */
export function cutPointAtOrAfter(cutPoints: readonly number[], first: number, index: number): number {
	return cutPoints.find((candidate) => candidate >= index) ?? cutPoints.at(-1) ?? first;
}

function isTurnStartEntry(entry: SessionEntry): boolean {
	if (entry.type === "compaction") {
		return false;
	}
	return sessionEntryToContextMessages(entry).some(isTurnStartMessage);
}

/**
 * Find valid cut points: indices of context-visible user-like or assistant messages.
 * Never cut at tool results (they must follow their tool call).
 * When we cut at an assistant message with tool calls, its tool results follow it
 * and will be kept.
 */
function findValidCutPoints(entries: SessionEntry[], startIndex: number, endIndex: number): number[] {
	const cutPoints: number[] = [];
	for (const [offset, entry] of entries.slice(startIndex, endIndex).entries()) {
		if (entry.type === "compaction") {
			continue;
		}
		if (sessionEntryToContextMessages(entry).some(isCutPointMessage)) {
			cutPoints.push(startIndex + offset);
		}
	}
	return cutPoints;
}

/**
 * Find the context-visible user-role message that starts the turn containing the given entry index.
 * Returns -1 if no turn start found before the index.
 */
export function findTurnStartIndex(entries: SessionEntry[], entryIndex: number, startIndex: number): number {
	const found = entries.slice(startIndex, entryIndex + 1).findLastIndex(isTurnStartEntry);
	return found === -1 ? -1 : startIndex + found;
}

/**
 * Find the cut point in session entries that keeps approximately `keepRecentTokens`.
 *
 * Algorithm: Walk backwards from newest, accumulating estimated message sizes.
 * Stop when we've accumulated >= keepRecentTokens. Cut at that point.
 *
 * Can cut at user OR assistant messages (never tool results). When cutting at an
 * assistant message with tool calls, its tool results come after and will be kept.
 *
 * Returns CutPointResult with:
 * - firstKeptEntryIndex: the entry index to start keeping from
 * - turnStartIndex: if cutting mid-turn, the user message that started that turn
 * - isSplitTurn: whether we're cutting in the middle of a turn
 *
 * Only considers entries between `startIndex` and `endIndex` (exclusive).
 */
export function findCutPoint(
	entries: SessionEntry[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
): CutPointResult {
	const cutPoints = findValidCutPoints(entries, startIndex, endIndex);
	const [firstCutPoint] = cutPoints;
	if (firstCutPoint === undefined) {
		return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
	}

	// Walk backwards from newest, accumulating estimated message sizes
	let accumulatedTokens = 0;
	let cutIndex = firstCutPoint; // Default: keep from first message (not header)

	for (const [offset, entry] of [...entries.slice(startIndex, endIndex).entries()].reverse()) {
		const messageTokens = sessionEntryToContextMessages(entry).reduce(
			(sum, message) => sum + estimateTokens(message),
			0,
		);
		if (messageTokens === 0) continue;
		accumulatedTokens += messageTokens;

		// Check if we've exceeded the budget
		if (accumulatedTokens >= keepRecentTokens) {
			cutIndex = cutPointAtOrAfter(cutPoints, firstCutPoint, startIndex + offset);
			break;
		}
	}

	// Scan backwards from cutIndex to include adjacent metadata entries that do not affect context.
	while (cutIndex > startIndex) {
		const prevEntry = entries[cutIndex - 1];
		// Stop at compaction boundaries or context-visible entries.
		if (
			prevEntry === undefined ||
			prevEntry.type === "compaction" ||
			sessionEntryToContextMessages(prevEntry).length > 0
		) {
			break;
		}
		cutIndex--;
	}

	// Determine if this is a split turn
	const startsTurn = isTurnStartEntry(itemAt(entries, cutIndex));
	const turnStartIndex = startsTurn ? -1 : findTurnStartIndex(entries, cutIndex, startIndex);

	return {
		firstKeptEntryIndex: cutIndex,
		turnStartIndex,
		isSplitTurn: !startsTurn && turnStartIndex !== -1,
	};
}
