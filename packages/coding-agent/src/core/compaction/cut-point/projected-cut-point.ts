/**
 * Cut-point detection over the projection a model actually sees (context edits and the previous compaction applied).
 * `prepareCompaction` uses this one; `findCutPoint` works on raw entries.
 */

import { type ProjectedSessionEntry, sessionEntryToContextMessages } from "../../session/session-manager.ts";
import { estimateTokens } from "../estimation/message-tokens.ts";
import { DEFAULT_CHARS_PER_TOKEN } from "../summary/algorithmic-summary.ts";
import { type CutPointResult, cutPointAtOrAfter, isCutPointMessage, isTurnStartMessage, itemAt } from "./cut-point.ts";

export function isProjectedTurnStart(entry: ProjectedSessionEntry): boolean {
	if (entry.sourceEntry.type === "compaction") return false;
	return entry.messages.some(isTurnStartMessage);
}

export function findProjectedTurnStartIndex(
	entries: ProjectedSessionEntry[],
	entryIndex: number,
	startIndex: number,
): number {
	const found = entries.slice(startIndex, entryIndex + 1).findLastIndex(isProjectedTurnStart);
	return found === -1 ? -1 : startIndex + found;
}

export function findProjectedCutPoint(
	entries: ProjectedSessionEntry[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
	charsPerToken = DEFAULT_CHARS_PER_TOKEN,
): CutPointResult {
	const cutPoints: number[] = [];
	for (const [offset, entry] of entries.slice(startIndex, endIndex).entries()) {
		if (entry.sourceEntry.type !== "compaction" && entry.messages.some(isCutPointMessage)) {
			cutPoints.push(startIndex + offset);
		}
	}
	const [firstCutPoint] = cutPoints;
	if (firstCutPoint === undefined) {
		return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
	}

	let accumulatedTokens = 0;
	let exceededBudget = false;
	let cutIndex = firstCutPoint;
	for (const [offset, entry] of [...entries.slice(startIndex, endIndex).entries()].reverse()) {
		const messageTokens = entry.messages.reduce((sum, message) => sum + estimateTokens(message, charsPerToken), 0);
		if (messageTokens === 0) continue;
		accumulatedTokens += messageTokens;
		if (accumulatedTokens >= keepRecentTokens) {
			exceededBudget = true;
			cutIndex = cutPointAtOrAfter(cutPoints, firstCutPoint, startIndex + offset);
			break;
		}
	}

	// A recovery attempt and its omission edits are context-invisible after the last
	// visible input. Advance only for a closed suffix containing an omitted assistant
	// attempt; arbitrary metadata must not move the cut past unsent input.
	const suffix = entries.slice(cutIndex + 1, endIndex);
	const isIntrinsicallyVisible = (entry: ProjectedSessionEntry): boolean =>
		entry.sourceEntry.type !== "context_edit" && sessionEntryToContextMessages(entry.sourceEntry).length > 0;
	const isOmitted = (entry: ProjectedSessionEntry): boolean =>
		isIntrinsicallyVisible(entry) && entry.messages.length === 0;
	const omittedSuffixIds = new Set(suffix.filter(isOmitted).map((entry) => entry.sourceEntry.id));
	const hasExternalReplacement = suffix.some(
		(entry) =>
			entry.sourceEntry.type === "context_edit" &&
			entry.sourceEntry.replacement !== null &&
			!omittedSuffixIds.has(entry.sourceEntry.targetId),
	);
	const isRecoveryOmissionSuffix =
		exceededBudget &&
		!hasExternalReplacement &&
		suffix.some(
			(entry) =>
				entry.sourceEntry.type === "message" && entry.sourceEntry.message.role === "assistant" && isOmitted(entry),
		) &&
		suffix.every(
			(entry) => entry.sourceEntry.type !== "compaction" && (!isIntrinsicallyVisible(entry) || isOmitted(entry)),
		);
	if (isRecoveryOmissionSuffix) cutIndex++;

	while (cutIndex > startIndex) {
		const previous = entries[cutIndex - 1];
		if (previous === undefined || previous.sourceEntry.type === "compaction" || previous.messages.length > 0) break;
		cutIndex--;
	}
	const startsTurn = isProjectedTurnStart(itemAt(entries, cutIndex));
	const turnStartIndex = startsTurn ? -1 : findProjectedTurnStartIndex(entries, cutIndex, startIndex);
	return {
		firstKeptEntryIndex: cutIndex,
		turnStartIndex,
		isSplitTurn: !startsTurn && turnStartIndex !== -1,
	};
}
