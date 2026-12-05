// The code mode tool's records: the module version, the run, journal and store documents and the start data they
// keep, the details rows, the tool's input and options, and the globals scripts call.

import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { CodemodeSandboxBase } from "@nycode/codemode/portable";
import { obj, type Static, str } from "@nycode/schema";
import { defineDoc } from "../definitions/documents.ts";
import type { ToolExecutionApi } from "../harness/types.ts";
import type { JsonObject } from "../types.ts";

/**
 * Version of everything in this module that turns stored results into what a script sees: result mapping, globals,
 * start data. Bump it when that changes, so a call started before an upgrade is not replayed by different code.
 */
export const CODEMODE_MODULE_VERSION = 2;

export const CODEMODE_TOOL_NAME = "codemode";

/** One tool as the script sees it: `tools.<jsName>`. */
/**
 * `structured`: the tool declares `structuredOutputSchema`, so an error result with a value resolves with it.
 * `hidden`: an internal tool of this extension (`nycode.codemode.*`), which scripts reach only through a global such as
 * `models.classify()`; never in `tools`, `ALL_TOOLS`, or tool search.
 */
export type DeclaredTool = { name: string; jsName: string; description: string; structured?: true; hidden?: true };

/** What a call starts with; a rerun starts the VM from exactly this. */
export type Start = {
	version: number;
	startedAt: number;
	seed: number;
	/** The VM's fingerprint, recorded by the first run before any call is admitted. */
	fingerprint?: string;
	/** `startedAt + timeout_ms` when the script set one. */
	deadline?: number;
	tools: DeclaredTool[];
	/**
	 * The namespaces the selected extensions declare (`Extension.namespace`), with their tools, as `describeNamespace()`
	 * and `searchTools()` see them; a namespace without tools yet is listed too.
	 */
	namespaces: { name: string; description?: string; instructions?: string; tools: string[] }[];
	globals: { name: string; spread: boolean }[];
	/** `max_output_tokens` of the script's options line, or the default. */
	maxOutputTokens: number;
	store: Record<string, JsonValue>;
};

type RunState = {
	start?: Start;
	/** Directory of the result's files (the full output, images), created once: a rerun writes the same files again. */
	outputDir?: string;
	/** The outcome, decided once. */
	result?: JsonObject;
};

export const CodemodeRunDoc = defineDoc<RunState>({
	kind: "nycode.codemode.run",
	version: 1,
	scope: "task",
	initial: () => ({}),
	// The document retires with its task.
	checkpointWhen: () => false,
});

export type JournalEntry = {
	/** The VM's call ID. Its result is the entry's position + 1 (`seq`). */
	id: number;
	/** The VM clock while it processes this result. */
	at: number;
	/** Calls the VM had issued after processing this result; absent until acknowledged. */
	issuedAfter?: number;
	/** A global's call and outcome; a tool's result is its nested call's. */
	global?: { name: string; args?: JsonValue; outcome: JsonObject };
};

type JournalState = {
	entries: JournalEntry[];
	/** Calls the VM had issued after the script's first run, before any result; absent until acknowledged. */
	firstIssued?: number;
};

export const CodemodeJournalDoc = defineDoc<JournalState>({
	kind: "nycode.codemode.journal",
	version: 1,
	scope: "task",
	initial: () => ({ entries: [] }),
	// The document retires with its task.
	checkpointWhen: () => false,
});

/**
 * What scripts keep with `store()` and read with `load()`, per conversation. Rewindable and copied as of the fork
 * point, so a fork sees the values as they were when its entry was committed.
 */
export const CodemodeStoreDoc = defineDoc<{ values: Record<string, JsonValue> }>({
	kind: "nycode.codemode.store",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ values: {} }),
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

/** One tool call a script made, as the code mode call's details show it. */
export type CodemodeNestedCall = {
	/** The VM's number for the call; its nested call ID is `<callId>/c<id>`. */
	id: number;
	name: string;
	/** Compact JSON of the arguments, cut for display. */
	args: string;
	status: "running" | "ok" | "error" | "cancelled";
	durationMs?: number;
	/** Error text, cut for display. */
	error?: string;
};

/**
 * The code mode call's details, in its result: its tool calls in the order it made them, with their status. Calls to
 * globals are not listed. While the script runs, UIs show its nested calls from `nycode.live.nestedTools`, so the list is
 * written once, with the result.
 */
export type CodemodeToolDetails = {
	calls: CodemodeNestedCall[];
	/** Temp file with the complete text output, when the output was cut to its token budget. */
	fullOutputPath?: string;
};

/** A function scripts call as a top-level global; its result is journaled. */
export type CodemodeGlobal = {
	readonly name: string;
	readonly spread?: boolean;
	execute(args: unknown, api: ToolExecutionApi, context: Context): Promise<JsonValue | undefined>;
};

export const codemodeSchema = obj({ code: str({ description: "Raw JavaScript source." }) }, { open: true });

export type CodemodeToolInput = Static<typeof codemodeSchema>;

export type CodemodeToolOptions = {
	/** Runs the scripts: `CodemodeSandbox` on Node, `RemoteCodemodeSandbox` on Cloudflare. */
	readonly sandbox: CodemodeSandboxBase;
	/** Estimated tokens the tool declarations in the `codemode` section may use. Default 3000. */
	readonly inlineBudget?: number;
	/** Give scripts `models.*`: the model catalog, classifiers, and image generation. Default true. */
	readonly models?: boolean;
	/** @internal Host functions scripts call as globals. */
	readonly globals?: readonly CodemodeGlobal[];
	/**
	 * End the script at the first `models.*` call that failed on authentication or an unknown model, instead of letting
	 * the script retry a call that cannot succeed. Default false.
	 */
	readonly stopOnModelAuthFailure?: boolean;
};

/** Outputs bounded by the script's own token budget; the Harness's limits only stop a runaway. */
export const OUTPUT_LIMITS = { maxBytes: 4 * 1024 * 1024, maxLines: 100_000 } as const;

/** Globals for finding tools, answered from the start data, so a replay sees what the first run saw. */
export const DISCOVERY_GLOBALS = ["searchTools", "describeTool", "describeNamespace"] as const;
export const DEFAULT_SEARCH_LIMIT = 8;
