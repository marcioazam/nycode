#!/usr/bin/env node

// Where the context cost of stored sessions comes from: usage outside assistant messages, prompt-cache
// misses by cause, what the re-read prompt is made of, repeated file reads, and what the eval-gated pruning
// planners would have removed before each compaction that really happened, what the cache warmer did before
// each miss after a pause, and how often a request follows an idle refresh. Read-only, no model call.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentMessage } from "@nycode/agent-core";
import { type CacheMissCause, collectCacheMisses } from "../../packages/coding-agent/src/core/prompt-cache/cache-stats.ts";
import { estimateTokens } from "../../packages/coding-agent/src/core/compaction/estimation/message-tokens.ts";
import {
	planMicrocompact,
	planMicrocompaction,
	resolveMicrocompactConfig,
} from "../../packages/coding-agent/src/core/compaction/pruning/microcompact.ts";
import { planToolResultPrune } from "../../packages/coding-agent/src/core/compaction/pruning/head-tail-prune.ts";
import { findShakeTargets, shakeNotice } from "../../packages/coding-agent/src/core/compaction/pruning/read-supersede-and-shake.ts";
import { findMatchingSessionFiles } from "../session-core/cost.ts";
import type { SessionProjection } from "../../packages/coding-agent/src/core/session/session-manager.ts";
import { SETTINGS_DEFAULTS } from "../../packages/coding-agent/src/core/settings/settings-defaults.ts";
import type { SessionEntry } from "../../packages/coding-agent/src/core/session/session-manager.ts";

interface Usage {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number };
}
interface Block {
	type?: string;
	text?: string;
	thinking?: string;
	id?: string;
	name?: string;
	arguments?: Record<string, unknown>;
}
interface Message {
	role?: string;
	provider?: string;
	timestamp?: number;
	content?: string | Block[];
	usage?: Usage;
	toolName?: string;
	toolCallId?: string;
	details?: { results?: Array<{ usage?: Usage & { cost?: number | { total?: number } } }> };
}
interface Entry {
	type?: string;
	id?: string;
	kind?: string;
	customType?: string;
	content?: unknown;
	summary?: string;
	usage?: Usage;
	message?: Message;
}
interface Sum {
	count: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}
interface MissSum {
	count: number;
	missedTokens: number;
	missedCost: number;
}

/** Tool results with this many newer results after them count as old: what a prune would remove. */
const KEEP_RECENT_RESULTS = 5;
const CHARS_PER_TOKEN = 4;

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
};
if (args.includes("--help") || args.includes("-h")) {
	console.log(`Usage: node scripts/session-reports/context-cost-stats.ts [options]

Options:
  --sessions-base <path>  Sessions base directory (default: ~/.nycode/agent/sessions)
  --cwd <path>            Project cwd to inspect (default: current cwd)
  --all-cwds              Inspect the sessions of every cwd
  -n, --days <days>       Sessions modified in the last N days (default: 14)
  --json                  Print JSON instead of text
  -h, --help              Show this help

Token counts of content are estimates (characters / ${CHARS_PER_TOKEN}); usage and cost are what the session recorded.`);
	process.exit(0);
}
const days = Number(option("--days") ?? option("-n") ?? 14);
if (!Number.isInteger(days) || days <= 0) throw new Error("--days must be a positive integer");
const sessionsBase = resolve(option("--sessions-base") ?? join(homedir(), ".nycode/agent/sessions"));
const cwd = resolve(option("--cwd") ?? process.cwd());
if (!existsSync(sessionsBase)) throw new Error(`Sessions directory not found: ${sessionsBase}`);
// --all-cwds walks every session directory; one cwd uses the same lookup as cost.ts and stats.ts (hashed and
// legacy dirs, plus any session whose header names this cwd). The legacy-only lookup missed every session written
// after SessionManager moved to hashed `--<slug>-<sha256_12>--` directories.
const cutoff = Date.now() - days * 86_400_000;
const files = (
	args.includes("--all-cwds")
		? readdirSync(sessionsBase)
				.map((name) => join(sessionsBase, name))
				.filter((dir) => existsSync(dir) && statSync(dir).isDirectory())
				.flatMap((dir) => readdirSync(dir).map((name) => join(dir, name)))
		: findMatchingSessionFiles(sessionsBase, cwd).files
).filter((file) => file.endsWith(".jsonl") && statSync(file).mtimeMs >= cutoff);

const usageBySource = new Map<string, Sum>();
const missesByCause = new Map<string, MissSum>();
const tokenTurns = new Map<string, number>();
const oldResultTokenTurns = new Map<string, number>();
const callsPerTurn = new Map<string, number>();
let promptTokenTurns = 0;
let turns = 0;
let reads = 0;
let repeatedReads = 0;
let repeatedReadChars = 0;
/** Refresh slots of the cache warmer on a 5-minute cache: 90% of the lifetime, repeated up to 30 minutes idle. */
const WARM_SLOT_MS = 270_000;
const CACHE_TTL_MS = 300_000;
const WARM_SLOTS = 6;
/** Per slot: settled turns still idle at the slot, and how many got their next request within one lifetime. */
const idleSlots = Array.from({ length: WARM_SLOTS }, () => ({ idle: 0, continued: 0 }));
const pauseMisses = new Map<string, MissSum>();
/** Misses per provider and cause: the warmer and the cache breakpoints only act where the provider documents its cache. */
const missesByProvider = new Map<string, MissSum>();
const addMiss = (sums: Map<string, MissSum>, key: string, miss: { missedTokens: number; missedCost: number }): void => {
	const sum = sums.get(key) ?? { count: 0, missedTokens: 0, missedCost: 0 };
	sum.count += 1;
	sum.missedTokens += miss.missedTokens;
	sum.missedCost += miss.missedCost;
	sums.set(key, sum);
};

/**
 * Count one settled turn: `gapMs` to the next request of the session, undefined when none followed. A turn with no
 * request after it only counts in the slots already observed in full (`observedMs` since it settled).
 */
function countIdleSlots(gapMs: number | undefined, observedMs = Number.POSITIVE_INFINITY): void {
	for (let slot = 0; slot < WARM_SLOTS; slot++) {
		const at = WARM_SLOT_MS * (slot + 1);
		if (gapMs !== undefined ? gapMs <= at : observedMs < at + CACHE_TTL_MS) return;
		idleSlots[slot].idle += 1;
		if (gapMs !== undefined && gapMs <= at + CACHE_TTL_MS) idleSlots[slot].continued += 1;
	}
}

/** Tokens each planner would remove, one sample per compaction. `stepped` is the cache-expired plan of `compaction.microcompact.mode`. */
const replay: Record<"stepped" | "microcompact" | "shake" | "pruneToolResults", number[]> = {
	stepped: [],
	microcompact: [],
	shake: [],
	pruneToolResults: [],
};
const KEEP_RECENT_TOKENS = SETTINGS_DEFAULTS.compaction.keepRecentTokens;
const SHAKE_NOTICE_TOKENS = Math.ceil(shakeNotice(99_999, "/tmp/nycode-shake/00000000.txt").length / CHARS_PER_TOKEN);

/** Run the planners over the messages the model held since the previous compaction. */
function replayPruning(segment: Array<{ id: string; message: Message }>): void {
	const messages = segment.map((item) => item.message) as unknown as AgentMessage[];
	const projection = {
		entries: segment.map((item, i) => ({ sourceEntry: { type: "message", id: item.id }, messages: [messages[i]] })),
		messages,
		thinkingLevel: "medium",
		model: null,
	} as unknown as SessionProjection;
	const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
	const branch = segment.map((item, i) => ({ type: "message", id: item.id, message: messages[i] }));
	replay.stepped.push(
		planMicrocompaction(
			branch as unknown as SessionEntry[],
			resolveMicrocompactConfig({ mode: "client" }, {}),
			{ idleMs: CACHE_TTL_MS, prefixTtlMs: CACHE_TTL_MS },
			projection,
		)?.savedTokensEstimate ?? 0,
	);
	replay.microcompact.push(sum(planMicrocompact(projection).map((edit) => edit.savedTokens)));
	replay.shake.push(
		sum(findShakeTargets(messages, KEEP_RECENT_TOKENS).map((m) => Math.max(0, estimateTokens(m) - SHAKE_NOTICE_TOKENS))),
	);
	replay.pruneToolResults.push(
		Math.round(sum(planToolResultPrune(projection, KEEP_RECENT_TOKENS).map((edit) => edit.savedChars)) / CHARS_PER_TOKEN),
	);
}

const bump = (map: Map<string, number>, key: string, amount: number): void => {
	map.set(key, (map.get(key) ?? 0) + amount);
};
const tokensOf = (value: unknown): number =>
	Math.ceil((typeof value === "string" ? value : (JSON.stringify(value) ?? "")).length / CHARS_PER_TOKEN);
const textChars = (content: Message["content"]): number =>
	typeof content === "string" ? content.length : (content ?? []).reduce((sum, b) => sum + (b.text?.length ?? 0), 0);

function addUsage(sums: Map<string, Sum>, source: string, usage: Usage, cost: number): void {
	const sum = sums.get(source) ?? { count: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	sum.count += 1;
	sum.input += usage.input ?? 0;
	sum.output += usage.output ?? 0;
	sum.cacheRead += usage.cacheRead ?? 0;
	sum.cacheWrite += usage.cacheWrite ?? 0;
	sum.cost += cost;
	sums.set(source, sum);
}

/** Session files are untyped input: fill the usage fields the cache-miss scan reads without checking. */
function withFullUsage(usage: Usage): Usage {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, ...usage.cost };
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...usage, cost };
}

function missBucket(cause: CacheMissCause, idleMs: number): string {
	if (cause !== "ttl_expired") return cause;
	const minutes = idleMs / 60_000;
	return `ttl_expired ${minutes < 15 ? "5-15min" : minutes < 30 ? "15-30min" : minutes < 60 ? "30-60min" : ">=60min"}`;
}

for (const file of files) {
	const live = new Map<string, number>();
	const oldResults = new Map<string, number>();
	const recent: Array<{ tool: string; tokens: number }> = [];
	const callArgs = new Map<string, Record<string, unknown>>();
	const readKeys = new Set<string>();
	const cacheEntries: Entry[] = [];
	const sessionUsage = new Map<string, Sum>();
	const segment: Array<{ id: string; message: Message }> = [];
	const warmsBefore = new Map<Message, number>();
	let warms = 0;
	let settledAt: number | undefined;
	let firstPrompt: number | undefined;

	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		let entry: Entry;
		try {
			entry = JSON.parse(line) as Entry;
		} catch {
			continue;
		}
		if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "context_edit") {
			cacheEntries.push(entry);
			if (entry.type !== "compaction") continue;
			if (entry.usage) addUsage(sessionUsage, "compaction summaries", entry.usage, entry.usage.cost?.total ?? 0);
			if (segment.length > 0) replayPruning(segment);
			segment.length = 0;
			live.clear();
			oldResults.clear();
			recent.length = 0;
			readKeys.clear();
			live.set("compaction summary", tokensOf(entry.summary ?? ""));
		} else if (entry.type === "usage" && entry.usage) {
			entry.usage = withFullUsage(entry.usage);
			cacheEntries.push(entry);
			if (entry.kind === "cache_warm") warms += 1;
			addUsage(sessionUsage, `usage entries: ${entry.kind ?? "unknown"}`, entry.usage, entry.usage.cost?.total ?? 0);
		} else if (entry.type === "custom_message") {
			bump(live, `injected message: ${entry.customType ?? "unknown"}`, tokensOf(entry.content ?? ""));
		} else if (entry.type === "message" && entry.message) {
			const message = entry.message;
			if (typeof message.content === "string") message.content = [{ type: "text", text: message.content }];
			if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") {
				segment.push({ id: entry.id ?? String(segment.length), message });
			}
			if (message.role === "assistant" && message.usage) {
				const usage = withFullUsage(message.usage);
				message.usage = usage;
				const prompt = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
				cacheEntries.push(entry);
				addUsage(sessionUsage, "assistant messages", usage, usage.cost?.total ?? 0);
				const blocks = typeof message.content === "string" ? [] : (message.content ?? []);
				const calls = blocks.filter((block) => block.type === "toolCall");
				warmsBefore.set(message, warms);
				warms = 0;
				// The warmer only runs where the cache lifetime is known: count idle slots on Anthropic turns.
				if (settledAt !== undefined && message.timestamp) countIdleSlots(message.timestamp - settledAt);
				settledAt =
					message.provider === "anthropic" && calls.length === 0 && message.timestamp ? message.timestamp : undefined;
				if (prompt > 0) {
					turns += 1;
					promptTokenTurns += prompt;
					firstPrompt ??= prompt;
					bump(tokenTurns, "fixed prefix (first request)", Math.min(firstPrompt, prompt));
					for (const [component, tokens] of live) bump(tokenTurns, component, tokens);
					for (const [tool, tokens] of oldResults) bump(oldResultTokenTurns, tool, tokens);
					bump(callsPerTurn, calls.length >= 2 ? "2+" : String(calls.length), 1);
				}
				for (const block of blocks) {
					if (block.type === "text") bump(live, "assistant text", tokensOf(block.text ?? ""));
					else if (block.type === "thinking") bump(live, "assistant thinking", tokensOf(block.thinking ?? ""));
					else if (block.type === "toolCall") {
						bump(live, "tool call arguments", tokensOf(block.arguments ?? {}));
						if (block.id) callArgs.set(block.id, block.arguments ?? {});
					}
				}
			} else if (message.role === "toolResult") {
				const tool = message.toolName?.startsWith("mcp__") ? "mcp" : (message.toolName ?? "unknown");
				const chars = textChars(message.content);
				const tokens = Math.ceil(chars / CHARS_PER_TOKEN);
				bump(live, `tool result: ${tool}`, tokens);
				recent.push({ tool, tokens });
				if (recent.length > KEEP_RECENT_RESULTS) {
					const aged = recent.shift();
					if (aged) bump(oldResults, aged.tool, aged.tokens);
				}
				const callArguments = callArgs.get(message.toolCallId ?? "") ?? {};
				const path = typeof callArguments.path === "string" ? callArguments.path : undefined;
				if (tool === "read" && path) {
					const key = `${path}\u0000${String(callArguments.offset)}\u0000${String(callArguments.limit)}`;
					reads += 1;
					if (readKeys.has(key)) {
						repeatedReads += 1;
						repeatedReadChars += chars;
					}
					readKeys.add(key);
				} else if ((tool === "edit" || tool === "write") && path) {
					for (const key of readKeys) if (key.startsWith(`${path}\u0000`)) readKeys.delete(key);
				}
				for (const result of tool === "subagent" ? (message.details?.results ?? []) : []) {
					const cost = typeof result.usage?.cost === "number" ? result.usage.cost : (result.usage?.cost?.total ?? 0);
					if (result.usage) addUsage(sessionUsage, "subagent results", result.usage, cost);
				}
			} else if (message.role === "user") {
				bump(live, "user messages", Math.ceil(textChars(message.content) / CHARS_PER_TOKEN));
			}
		}
	}

	if (settledAt !== undefined) countIdleSlots(undefined, Date.now() - settledAt);
	// A session that records subagent usage entries already counts those runs; do not count the results too.
	if (sessionUsage.has("usage entries: subagent")) sessionUsage.delete("subagent results");
	for (const [source, sum] of sessionUsage) {
		const total = usageBySource.get(source);
		if (!total) usageBySource.set(source, sum);
		else for (const key of Object.keys(sum) as Array<keyof Sum>) total[key] += sum[key];
	}
	// shortcut: without a model catalog a miss on a turn with no cache read is priced at the full paid rate;
	// pass real prices when this cost has to be exact.
	const misses = collectCacheMisses(cacheEntries as unknown as SessionEntry[], { getModel: () => undefined });
	for (const [assistant, miss] of misses) {
		const message = assistant as unknown as Message;
		const cause = missBucket(miss.cause, miss.idleMs);
		addMiss(missesByCause, cause, miss);
		addMiss(missesByProvider, `${message.provider ?? "unknown"}: ${miss.cause}`, miss);
		// The warmer only runs where the cache lifetime is known: the pause table is Anthropic's.
		if (miss.cause !== "ttl_expired" || message.provider !== "anthropic") continue;
		const refreshed = (warmsBefore.get(message) ?? 0) > 0;
		const what = refreshed ? "refreshed, then left to expire" : "never refreshed";
		addMiss(pauseMisses, `${cause.slice("ttl_expired ".length)}, ${what}`, miss);
	}
}

const sorted = <T>(map: Map<string, T>, weight: (value: T) => number): Array<[string, T]> =>
	[...map].sort((a, b) => weight(b[1]) - weight(a[1]));
const quantile = (values: number[], q: number): number =>
	values.length === 0 ? 0 : [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))];
const report = {
	sessions: files.length,
	turns,
	usage: Object.fromEntries(sorted(usageBySource, (sum) => sum.cost)),
	totalCost: [...usageBySource.values()].reduce((sum, source) => sum + source.cost, 0),
	cacheMisses: Object.fromEntries(sorted(missesByCause, (sum) => sum.missedTokens)),
	cacheMissesByProvider: Object.fromEntries(sorted(missesByProvider, (sum) => sum.missedTokens)),
	pauseMisses: Object.fromEntries(sorted(pauseMisses, (sum) => sum.missedTokens)),
	idleContinuation: idleSlots.map((slot, index) => ({
		idleMinutes: (WARM_SLOT_MS * (index + 1)) / 60_000,
		stillIdle: slot.idle,
		continuedWithinCacheLifetime: slot.continued,
		probability: slot.idle === 0 ? 0 : slot.continued / slot.idle,
	})),
	promptTokenTurns,
	composition: Object.fromEntries(sorted(tokenTurns, (value) => value)),
	oldToolResults: Object.fromEntries(sorted(oldResultTokenTurns, (value) => value)),
	toolCallsPerTurn: Object.fromEntries(callsPerTurn),
	reads: { reads, repeated: repeatedReads, repeatedChars: repeatedReadChars },
	pruningReplay: {
		compactions: replay.microcompact.length,
		planners: Object.fromEntries(
			Object.entries(replay).map(([name, values]) => [
				name,
				{ median: quantile(values, 0.5), p90: quantile(values, 0.9), total: values.reduce((a, b) => a + b, 0) },
			]),
		),
	},
};

if (args.includes("--json")) {
	console.log(JSON.stringify(report, null, 2));
} else {
	const int = (value: number): string => Math.round(value).toLocaleString("en-US");
	const share = (value: number): string => `${promptTokenTurns > 0 ? ((value / promptTokenTurns) * 100).toFixed(1) : "0.0"}%`;
	console.log(`Sessions: ${report.sessions}  model turns: ${int(turns)}  recorded cost: $${report.totalCost.toFixed(2)}`);
	console.log("\nUsage by source (calls, cost, input, cache read, cache write, output):");
	for (const [source, sum] of Object.entries(report.usage)) {
		console.log(
			`  ${source.padEnd(28)} ${int(sum.count).padStart(7)} $${sum.cost.toFixed(2).padStart(9)} ${int(sum.input).padStart(13)} ${int(sum.cacheRead).padStart(15)} ${int(sum.cacheWrite).padStart(13)} ${int(sum.output).padStart(12)}`,
		);
	}
	console.log("\nPrompt-cache misses by cause (count, tokens paid again, extra cost):");
	for (const [cause, sum] of Object.entries(report.cacheMisses)) {
		console.log(`  ${cause.padEnd(28)} ${int(sum.count).padStart(7)} ${int(sum.missedTokens).padStart(15)} $${sum.missedCost.toFixed(2).padStart(9)}`);
	}
	console.log("\nPrompt-cache misses by provider and cause (count, tokens paid again, extra cost):");
	for (const [provider, sum] of Object.entries(report.cacheMissesByProvider)) {
		console.log(`  ${provider.padEnd(34)} ${int(sum.count).padStart(7)} ${int(sum.missedTokens).padStart(15)} $${sum.missedCost.toFixed(2).padStart(9)}`);
	}
	console.log("\nAnthropic misses after a pause, by what the cache warmer did (count, tokens paid again, extra cost):");
	for (const [what, sum] of Object.entries(report.pauseMisses)) {
		console.log(`  ${what.padEnd(46)} ${int(sum.count).padStart(7)} ${int(sum.missedTokens).padStart(15)} $${sum.missedCost.toFixed(2).padStart(9)}`);
	}
	console.log("\nSettled Anthropic turns: chance of a request within one cache lifetime of each idle refresh:");
	for (const slot of report.idleContinuation) {
		console.log(`  idle ${slot.idleMinutes.toFixed(1).padStart(4)} min  still idle ${int(slot.stillIdle).padStart(6)}  continued ${int(slot.continuedWithinCacheLifetime).padStart(6)}  ${slot.probability.toFixed(3)}`);
	}
	console.log(`\nWhat the prompts carried, in token-turns (${int(promptTokenTurns)} in all; content is estimated):`);
	for (const [component, value] of Object.entries(report.composition)) {
		console.log(`  ${component.padEnd(40)} ${int(value).padStart(16)} ${share(value).padStart(6)}`);
	}
	console.log(`\nTool results older than the ${KEEP_RECENT_RESULTS} newest, in token-turns:`);
	for (const [tool, value] of Object.entries(report.oldToolResults)) {
		console.log(`  ${tool.padEnd(40)} ${int(value).padStart(16)} ${share(value).padStart(6)}`);
	}
	console.log(`\nTool calls per model turn: ${JSON.stringify(report.toolCallsPerTurn)}`);
	console.log(`File reads: ${int(reads)}, repeated with no edit between: ${int(repeatedReads)} (${int(repeatedReadChars)} characters)`);
	console.log(`\nTokens each pruning planner would remove before a summary (${report.pruningReplay.compactions} compactions; median, p90, total):`);
	for (const [name, stat] of Object.entries(report.pruningReplay.planners)) {
		console.log(`  ${name.padEnd(28)} ${int(stat.median).padStart(9)} ${int(stat.p90).padStart(9)} ${int(stat.total).padStart(13)}`);
	}
}
