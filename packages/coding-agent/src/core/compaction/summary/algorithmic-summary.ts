/**
 * Adaptive token calibration (`charsPerToken` clamped to [2, 6]) and deterministic 0-LLM
 * algorithmic compaction summary used as:
 * 1. An automatic fail-safe fallback when LLM compaction fails with a recoverable error
 *    (context overflow, 429/overloaded, 502/503/529, network/timeout/offline).
 * 2. An explicit opt-in compaction mode (`compaction.mode = "algorithmic"`).
 *
 * Clean-room implementation: 0 external dependencies, 0 tool schema tokens, < 2 ms runtime.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { sliceHead } from "../../tools/truncate.ts";

export const DEFAULT_CHARS_PER_TOKEN = 4;
export const MIN_CHARS_PER_TOKEN = 2;
export const MAX_CHARS_PER_TOKEN = 6;
export const DEFAULT_ALGORITHMIC_MAX_CHARS = 6000;
const TRUNCATION_SUFFIX = "\n\n[algorithmic summary truncated]";

/**
 * Calibrate `charsPerToken` from observed provider token usage (`sourceChars / tokensBefore`),
 * clamped strictly to `[2, 6]`. Falls back to `4` when valid provider usage is unavailable.
 */
export function estimateCalibratedCharsPerToken(sourceChars: number, tokensBefore: number | undefined): number {
	if (
		tokensBefore === undefined ||
		!Number.isFinite(tokensBefore) ||
		tokensBefore <= 0 ||
		!Number.isFinite(sourceChars) ||
		sourceChars <= 0
	) {
		return DEFAULT_CHARS_PER_TOKEN;
	}
	const ratio = sourceChars / tokensBefore;
	if (!Number.isFinite(ratio) || ratio <= 0) return DEFAULT_CHARS_PER_TOKEN;
	return Math.max(MIN_CHARS_PER_TOKEN, Math.min(MAX_CHARS_PER_TOKEN, ratio));
}

/** Estimate token count for a character budget using a calibrated `charsPerToken` ratio. */
export function estimateTokensCalibrated(chars: number, charsPerToken = DEFAULT_CHARS_PER_TOKEN): number {
	if (!Number.isFinite(chars) || chars <= 0) return 0;
	const safeRatio =
		Number.isFinite(charsPerToken) && charsPerToken > 0
			? Math.max(MIN_CHARS_PER_TOKEN, Math.min(MAX_CHARS_PER_TOKEN, charsPerToken))
			: DEFAULT_CHARS_PER_TOKEN;
	return Math.ceil(chars / safeRatio);
}

const NON_RECOVERABLE_MARKERS = [
	"attempted to call a tool",
	"generation hit the token cap",
	"summary is incomplete",
	"aborted",
];

const RECOVERABLE_ERROR_PATTERNS: readonly RegExp[] = [
	/\b(?:429|500|502|503|504|529)\b/,
	/\b(?:rate[ _-]?limit|too many requests|overloaded|service unavailable|temporarily unavailable)\b/i,
	/\b(?:context[ _-]?length[ _-]?exceeded|prompt is too long|maximum context|token limit|request too large|input is too long|context window)\b/i,
	/\b(?:timeout|timed out|etimedout|econnreset|econnrefused|enotfound|ehostunreach|epipe|socket hang up|fetch failed|network error|offline|terminated)\b/i,
	// No LLM summary gets past a provider refusal or a spent plan; the session would otherwise grow until it overflows.
	/\b(?:terms of service|usage limit|quota exceeded|resource_exhausted)\b/i,
];

/**
 * Decide whether a compaction LLM error is recoverable via algorithmic fallback.
 * Never swallows user aborts or deterministic summarization contract errors (`toolCall`, `length`).
 */
export function isRecoverableCompactionError(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return false;
	if (error instanceof Error && error.name === "AbortError") return false;
	const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
	if (!message) return false;
	for (const blocked of NON_RECOVERABLE_MARKERS) {
		if (message.includes(blocked)) return false;
	}
	return RECOVERABLE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export interface AlgorithmicSummaryOptions {
	readonly previousSummary?: string;
	readonly customInstructions?: string;
	readonly maxChars?: number;
}

interface ScoredCandidate {
	readonly text: string;
	readonly score: number;
	readonly order: number;
}

const ERROR_LINE_RE =
	/\b(?:error|exception|failed|failure|assertionerror|typeerror|referenceerror|syntaxerror|enoent|eacces|econnrefused|status\s+[45]\d\d)\b/i;
const DECISION_LINE_RE =
	/\b(?:decided|decision|constraint|must|never|always|fixed|implemented|updated|verified|blocker|todo|next|keep|avoid|because)\b/i;
const PATH_HINT_RE = /(?:^|[\s`'"])(?:[a-zA-Z0-9._-]+\/)+[a-zA-Z0-9._-]+(?::\d+)?/;

function extractPlainText(content: string | readonly { type: string; text?: string }[]): string {
	if (typeof content === "string") return content;
	const out: string[] = [];
	for (const block of content) {
		if (block.type === "text" && block.text) out.push(block.text);
	}
	return out.join("\n");
}

function compactSingleLine(text: string, maxLen: number): string {
	const cleaned = text.replace(/\s+/g, " ").trim();
	if (cleaned.length <= maxLen) return cleaned;
	return `${sliceHead(cleaned, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function extractOpenObjectivesFromPrevious(previousSummary: string | undefined): string[] {
	if (!previousSummary) return [];
	const lines = previousSummary.split("\n");
	const objectives: string[] = [];
	let inSection = false;
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (/^open objectives:/i.test(line)) {
			inSection = true;
			continue;
		}
		if (inSection) {
			if (!line || line.startsWith("#") || /^[A-Z][A-Za-z ]+:$/.test(line)) {
				if (objectives.length > 0 || line.startsWith("#")) break;
				continue;
			}
			const item = line.replace(/^[-*]\s*/, "").trim();
			if (item && item.toLowerCase() !== "(none)") {
				objectives.push(compactSingleLine(item, 220));
			}
		}
	}
	return objectives.slice(0, 6);
}

function dedupePush(target: ScoredCandidate[], seen: Set<string>, text: string, score: number, order: number): void {
	const normalized = text.trim();
	if (!normalized) return;
	const key = normalized.toLowerCase();
	if (seen.has(key)) return;
	seen.add(key);
	target.push({ text: normalized, score, order });
}

/**
 * Deterministically build a bounded structured compaction summary without calling an LLM.
 * Preserves root goal, latest user intents, active errors, file/command anchors, and high-signal decisions.
 */
export function buildAlgorithmicSummary(
	messages: readonly AgentMessage[],
	options: AlgorithmicSummaryOptions = {},
): string {
	const maxChars = Math.max(600, options.maxChars ?? DEFAULT_ALGORITHMIC_MAX_CHARS);
	const userPrompts: string[] = [];
	const errors: ScoredCandidate[] = [];
	const decisions: ScoredCandidate[] = [];
	const commands: string[] = [];
	const seenErrors = new Set<string>();
	const seenDecisions = new Set<string>();
	const seenCommands = new Set<string>();
	const total = Math.max(1, messages.length);

	for (const [idx, msg] of messages.entries()) {
		const recencyBonus = (idx + 1) / total;

		switch (msg.role) {
			case "user": {
				const raw = extractPlainText(msg.content);
				const compact = compactSingleLine(raw, 280);
				if (compact) userPrompts.push(compact);
				break;
			}
			case "assistant": {
				for (const block of msg.content) {
					if (block.type === "text") {
						for (const rawLine of block.text.split("\n")) {
							const line = compactSingleLine(rawLine, 220);
							if (line.length < 12) continue;
							if (ERROR_LINE_RE.test(line)) {
								dedupePush(errors, seenErrors, line, 3 + recencyBonus * 2, idx);
							} else if (DECISION_LINE_RE.test(line) || PATH_HINT_RE.test(line)) {
								const score =
									(DECISION_LINE_RE.test(line) ? 2 : 0) +
									(PATH_HINT_RE.test(line) ? 1.5 : 0) +
									recencyBonus * 2;
								dedupePush(decisions, seenDecisions, line, score, idx);
							}
						}
					} else if (block.type === "toolCall") {
						const command = block.arguments.command;
						if (block.name === "bash" && typeof command === "string") {
							const cmd = compactSingleLine(command, 140);
							if (cmd && !seenCommands.has(cmd)) {
								seenCommands.add(cmd);
								commands.push(cmd);
							}
						}
					}
				}
				break;
			}
			case "toolResult": {
				const text = extractPlainText(msg.content);
				const lines = text
					.split("\n")
					.map((l) => compactSingleLine(l, 220))
					.filter(Boolean);
				if (msg.isError) {
					const head = lines[0] ?? `${msg.toolName} returned an error`;
					dedupePush(errors, seenErrors, `[${msg.toolName}] ${head}`, 6 + recencyBonus * 3, idx);
				} else {
					for (const line of lines.slice(0, 40)) {
						if (ERROR_LINE_RE.test(line)) {
							dedupePush(errors, seenErrors, `[${msg.toolName}] ${line}`, 4 + recencyBonus * 2, idx);
							break;
						}
					}
				}
				break;
			}
			case "bashExecution": {
				const cmd = compactSingleLine(msg.command, 140);
				if (cmd && !seenCommands.has(cmd)) {
					seenCommands.add(cmd);
					commands.push(cmd);
				}
				if (msg.exitCode !== 0) {
					const firstErr = compactSingleLine(msg.output.split("\n").find((l) => l.trim().length > 0) ?? "", 200);
					dedupePush(
						errors,
						seenErrors,
						`[bash exit ${msg.exitCode}] ${cmd}${firstErr ? `: ${firstErr}` : ""}`,
						6 + recencyBonus * 3,
						idx,
					);
				}
				break;
			}
			case "compactionSummary":
			case "branchSummary": {
				const snippet = compactSingleLine(msg.summary, 240);
				if (snippet) dedupePush(decisions, seenDecisions, snippet, 2.5 + recencyBonus, idx);
				break;
			}
			default:
				break;
		}
	}

	const rootGoal = userPrompts[0] ?? "Continue the active task from prior session context.";
	const recentUsers = userPrompts.length > 1 ? userPrompts.slice(-2) : [];
	const priorObjectives = extractOpenObjectivesFromPrevious(options.previousSummary);
	const topErrors = errors
		.sort((a, b) => b.score - a.score || b.order - a.order)
		.slice(0, 6)
		.sort((a, b) => a.order - b.order);
	const topDecisions = decisions
		.sort((a, b) => b.score - a.score || b.order - a.order)
		.slice(0, 8)
		.sort((a, b) => a.order - b.order);
	const recentCommands = commands.slice(-6);

	const sections: string[] = [];
	sections.push("## Goal");
	sections.push(rootGoal);
	sections.push("");
	sections.push("TASK AS OF THIS BLOCK:");
	sections.push(
		`Deterministic algorithmic compaction checkpoint covering ${messages.length} earlier message(s) (0-LLM).`,
	);
	sections.push("");
	sections.push("Open objectives:");
	const openItems = [...priorObjectives];
	for (const recent of recentUsers) {
		if (!openItems.some((item) => item.toLowerCase() === recent.toLowerCase())) {
			openItems.push(recent);
		}
	}
	if (openItems.length === 0) {
		sections.push(`- ${rootGoal}`);
	} else {
		for (const item of openItems.slice(0, 6)) {
			sections.push(`- ${item}`);
		}
	}

	if (options.customInstructions?.trim()) {
		sections.push("");
		sections.push("## Focus Instructions");
		sections.push(compactSingleLine(options.customInstructions, 280));
	}

	if (topErrors.length > 0) {
		sections.push("");
		sections.push("## Active Errors & Blockers");
		for (const err of topErrors) {
			sections.push(`- ${err.text}`);
		}
	}

	if (topDecisions.length > 0) {
		sections.push("");
		sections.push("## Key Decisions & Progress");
		for (const dec of topDecisions) {
			sections.push(`- ${dec.text}`);
		}
	}

	// File lists are appended once by compact() via formatFileOperations.
	if (recentCommands.length > 0) {
		sections.push("");
		sections.push("## Workspace Anchors");
		sections.push(`- Recent commands: ${recentCommands.map((c) => `\`${c}\``).join("; ")}`);
	}

	sections.push("");
	sections.push("## Next Steps");
	const latestUser = recentUsers.at(-1);
	if (topErrors.length > 0) {
		sections.push("1. Resolve the active error(s) listed above and re-run verification.");
	} else if (latestUser !== undefined) {
		sections.push(`1. Continue addressing the latest request: ${latestUser}`);
	} else {
		sections.push("1. Resume work on the open objective(s) listed above.");
	}

	const raw = sections.join("\n").trim();
	if (raw.length <= maxChars) return raw;
	return `${sliceHead(raw, Math.max(1, maxChars - TRUNCATION_SUFFIX.length)).trimEnd()}${TRUNCATION_SUFFIX}`;
}
