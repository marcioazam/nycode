// The eval-gated `experimental` block of the nycode settings: one off-by-default flag per experiment.
import { Type } from "typebox";
import { SETTINGS_DEFAULTS } from "../settings-defaults.ts";

/** An optional boolean setting with its default. */
export const flag = (description: string, fallback: boolean) =>
	Type.Optional(Type.Boolean({ description, default: fallback }));

const exp = (key: keyof typeof SETTINGS_DEFAULTS.experimental, env: string, description: string) =>
	flag(`${description} Eval-gated, off by default. ${env} takes precedence.`, SETTINGS_DEFAULTS.experimental[key]);

export const ExperimentalSettingsSchema = Type.Object({
	pruneToolResults: exp(
		"pruneToolResults",
		"NYCODE_EXP_PRUNE_TOOL_RESULTS",
		"Before compacting, replace old large tool results outside the recent tail with a short stub.",
	),
	freezeMemorySnapshot: exp(
		"freezeMemorySnapshot",
		"NYCODE_EXP_FREEZE_MEMORY",
		"Load identical AGENTS.md and CLAUDE.md once (the memory index is always frozen per session).",
	),
	imageOffloadOnOverflow: exp(
		"imageOffloadOnOverflow",
		"NYCODE_EXP_IMAGE_OFFLOAD",
		"When a request overflows the context window, drop the oldest images from earlier turns and retry once.",
	),
	loopGuard: exp(
		"loopGuard",
		"NYCODE_EXP_LOOP_GUARD",
		"Remind the model after 3, 5 and 8 consecutive identical tool calls.",
	),
	emptyResponseRetry: exp(
		"emptyResponseRetry",
		"NYCODE_EXP_EMPTY_RETRY",
		"Retry up to twice when the model ends a turn with no text and no tool call.",
	),
	sessionSearch: exp(
		"sessionSearch",
		"NYCODE_EXP_SESSION_SEARCH",
		"Register a deferred session_search tool backed by a lazy SQLite FTS5 index of past sessions.",
	),
	anchoredContextDelta: exp(
		"anchoredContextDelta",
		"NYCODE_EXP_CONTEXT_DELTA",
		"After compaction or context edits, project context usage from the last reported usage plus a signed estimate delta.",
	),
	subagentForkContext: exp(
		"subagentForkContext",
		"NYCODE_EXP_SUBAGENT_FORK",
		"Add forkContext to the subagent tool: the child starts from the parent's completed turns on the same model.",
	),
	layeredCompaction: exp(
		"layeredCompaction",
		"NYCODE_EXP_LAYERED_COMPACTION",
		"Compaction keeps a full-text archive of what it summarizes (<session>.archive.ndjson, 0600) searchable with a deferred compaction_archive tool, and its prompt dates the state (TASK AS OF THIS BLOCK), carries open objectives forward and keeps file:line references and errors verbatim.",
	),
	codemodeV2: exp(
		"codemodeV2",
		"NYCODE_EXP_CODEMODE_V2",
		"codemode payloads: a payloads field whose strings the script reads as payloads.<key> without escaping (a missing key fails before the script starts), and images returned by nested tools appended to the script result.",
	),
	webV2: exp(
		"webV2",
		"NYCODE_EXP_WEB_V2",
		"web_fetch v2: main-content extraction without navigation or data: URIs, local PDF text, a disk cache (0600, 15 min) read in slices with offset/limit/find, the prompt step on the cheapest same-provider model over page text fenced as untrusted, and refusal under NYCODE_OFFLINE.",
	),
	subagentV2: exp(
		"subagentV2",
		"NYCODE_EXP_SUBAGENT_V2",
		"Subagent tree limits: a timeout_ms field (handoff steer at 80%, stop at 100%), each child's tools capped by its parent's, a brief's '## Allowed edit surfaces' enforced in the child, and the files the harness saw change listed in the result.",
	),
	subagentOutputSchema: exp(
		"subagentOutputSchema",
		"NYCODE_EXP_SUBAGENT_SCHEMA",
		"Add outputSchema to the subagent tool: the child returns JSON validated by a structured_output tool.",
	),
	searchV2: exp(
		"searchV2",
		"NYCODE_EXP_SEARCH_V2",
		"grep and find: refuse match-everything patterns, smart case, exclude globs, page cursor, grep rows grouped by file with a git mark, weak find results cut to samples.",
	),
	contentGuards: exp(
		"contentGuards",
		"NYCODE_EXP_CONTENT_GUARDS",
		"Scan read and web_fetch text for content aimed at the model (hidden characters, directives for summaries, script or credential links) and append an advisory; stop a write that would remove 60% or more of a curated document (docs, plans, agent files) of 40+ lines.",
	),
	memorySearch: exp(
		"memorySearch",
		"NYCODE_EXP_MEMORY_SEARCH",
		"Add a deferred memory_search tool (SQLite FTS5 index beside the memory notes, with hit counts) and note#section reads.",
	),
	contextIndex: exp(
		"contextIndex",
		"NYCODE_EXP_CONTEXT_INDEX",
		"Index tool output above 8 KiB (in-memory SQLite FTS5) and show its head, matching chunks and tail with a handle for a context_search tool; after a compaction, restore a 2 KiB block of recent requests, edited files and open errors.",
	),
	lspV2: exp(
		"lspV2",
		"NYCODE_EXP_LSP_V2",
		"LSP: name cold, missing or failed diagnostics instead of reporting clean, cap the post-edit wait at 4 s (late results follow), report open dependents, and add lsp_rename, lsp_code_action, lsp_implementation, lsp_type_definition and lsp_call_hierarchy.",
	),
	checkpointShellChanges: exp(
		"checkpointShellChanges",
		"NYCODE_EXP_CHECKPOINT_SHELL",
		"Include files changed by bash in git-checkpoint snapshots (git repositories only).",
	),
	compactPrecompute: exp(
		"compactPrecompute",
		"NYCODE_EXP_COMPACT_PRECOMPUTE",
		"Compute the compaction summary in the background over the cached prefix before the threshold is reached.",
	),
	goalSessionJudge: exp(
		"goalSessionJudge",
		"NYCODE_EXP_GOAL_SESSION_JUDGE",
		"Judge /goal conditions with the session model over the session's cached prefix instead of a small model.",
	),
	goalStallOnRepeat: exp(
		"goalStallOnRepeat",
		"NYCODE_EXP_GOAL_STALL",
		"Pause a /goal after 3 consecutive verdicts with the same reason.",
	),
	outputTokenContinue: exp(
		"outputTokenContinue",
		"NYCODE_EXP_OUTPUT_CONTINUE",
		"Continue up to twice when a reply stops at the output token limit.",
	),
	subagentMaxTurnsSummary: exp(
		"subagentMaxTurnsSummary",
		"NYCODE_EXP_MAXTURNS_SUMMARY",
		"Give a subagent that reaches maxTurns one final tool-less turn to summarize its work.",
	),
	editMissHint: exp(
		"editMissHint",
		"NYCODE_EXP_EDIT_MISS_HINT",
		"When edit cannot find oldText, add the likely matching lines or note that newText is already present.",
	),
	runWaitHandoff: exp(
		"runWaitHandoff",
		"NYCODE_EXP_RUN_WAIT_HANDOFF",
		"In the main interactive session, a `run wait` that times out marks the run as awaited (its finish starts a turn) and tells the model not to wait again.",
	),
	hideDeniedTools: exp(
		"hideDeniedTools",
		"NYCODE_EXP_HIDE_DENIED_TOOLS",
		"Leave tools denied by a permissions.deny rule without specifier out of the tools sent to the model.",
	),
	openaiLowVerbosity: exp(
		"openaiLowVerbosity",
		"NYCODE_EXP_OPENAI_LOW_VERBOSITY",
		"Send text.verbosity low to GPT-5 and later models on the OpenAI and Azure OpenAI Responses APIs.",
	),
	gptPrompt: exp(
		"gptPrompt",
		"NYCODE_EXP_GPT_PROMPT",
		"Use the GPT-tuned base instructions when the session model is a GPT model.",
	),
	applyPatch: exp(
		"applyPatch",
		"NYCODE_EXP_APPLY_PATCH",
		"Give GPT-5 and later models an apply_patch tool in place of edit and write.",
	),
	forkNotice: exp(
		"forkNotice",
		"NYCODE_EXP_FORK_NOTICE",
		"After a fork with background subagent runs still active, tell the model where their results will arrive.",
	),
	modelIdentity: exp(
		"modelIdentity",
		"NYCODE_EXP_MODEL_IDENTITY",
		"State the session model's provider and id in a dynamic system prompt section.",
	),
	compactRunsCheckpoint: exp(
		"compactRunsCheckpoint",
		"NYCODE_EXP_COMPACT_RUNS",
		"After compaction, list the background subagent runs still active with their ids.",
	),
	subagentCacheAffinity: exp(
		"subagentCacheAffinity",
		"NYCODE_EXP_SUBAGENT_CACHE_AFFINITY",
		"Send subagent requests with the parent session's prompt cache key.",
	),
	instructionDiff: exp(
		"instructionDiff",
		"NYCODE_EXP_INSTRUCTION_DIFF",
		"When project instruction files change mid-session, send the model a unified diff instead of the whole section.",
	),
});
