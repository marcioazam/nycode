// One execution of the code mode tool (`CodemodeCall`): a first run, or a rerun that replays the journal; see the
// replay design at the top of `codemode.ts`.

import type { Context } from "@nycode/chord/context";
import { ownedSlice } from "@nycode/chord/delta";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import { toCodemodeIdentifier } from "@nycode/codemode/declarations";
import type { CodemodeHostCall, CodemodeOutcome, CodemodeResult, CodemodeRun } from "@nycode/codemode/portable";
import { parseCodemodeSource } from "@nycode/codemode/source";
import type { ExecutionEnv } from "../env/index.ts";
import { errorMessage } from "../errors.ts";
import { NestedCallDoc, type ToolTaskInput } from "../harness/tool-calls/task-types.ts";
import type {
	NestedToolExecutionResult,
	ToolDiagnostic,
	ToolExecutionApi,
	ToolExecutionResult,
} from "../harness/types.ts";
import type { JsonObject } from "../types.ts";
import { declaredNamespaces, discover, namespacesOf, sampleOf } from "./describe.ts";
import {
	CATALOG_GLOBALS,
	CODEMODE_INTERNAL_PREFIX,
	catalogCall,
	GENERATE_IMAGES_TOOL,
	isModelCallAuthStop,
	MODEL_CALLS,
	ModelCallWindow,
} from "./models.ts";
import { DEFAULT_MAX_OUTPUT_TOKENS, formatResult, type OutputFile, outcomeOf } from "./output.ts";
import {
	CODEMODE_MODULE_VERSION,
	CodemodeJournalDoc,
	type CodemodeNestedCall,
	CodemodeRunDoc,
	CodemodeStoreDoc,
	type CodemodeToolDetails,
	type CodemodeToolOptions,
	type DeclaredTool,
	DISCOVERY_GLOBALS,
	type JournalEntry,
	OUTPUT_LIMITS,
	type Start,
} from "./records.ts";

const ARGS_PREVIEW_CHARS = 200;
const ERROR_PREVIEW_CHARS = 500;
const MAX_TRUNCATION_EXAMPLES = 5;
const MAX_TRUNCATION_MESSAGE_CHARS = 2048;

function cut(text: string, max: number): string {
	// A copy: the row outlives the arguments or error text it previews.
	return text.length > max ? `${ownedSlice(text, 0, max - 3)}...` : text;
}

function errorResult(message: string): ToolExecutionResult {
	return { output: [{ type: "text", text: message }], isError: true };
}

/** One execution of the code mode tool: a first run, or a rerun after a restart that replays the journal. */
export class CodemodeCall {
	private readonly options: CodemodeToolOptions;
	private readonly api: ToolExecutionApi;
	private readonly context: Context;
	private readonly controller = new AbortController();
	private run!: CodemodeRun;
	private start!: Start;
	/** The journal as this attempt found it; replay delivers exactly these. */
	private replayed: JournalEntry[] = [];
	/** Entries in the journal, replayed and live; the next delivery is `length + 1`. */
	private journalLength = 0;
	/** Replayed entries delivered so far. */
	private nextReplayed = 0;
	private replaying = false;
	/** Whether an earlier attempt ran this call: its nested call keys may already exist. */
	private rerun = false;
	/** Whether live calls may launch; before, they are held (see `release()`). */
	private released = false;
	/** The count an earlier attempt recorded after the script's first run. */
	private firstIssued: number | undefined;
	/** The highest issued count known to be committed: calls up to it may launch. */
	private durableIssued = 0;
	/** Live calls waiting for their issued count to be committed. */
	private waiting: CodemodeHostCall[] = [];
	/** Journal index of each replayed call ID. */
	private replayIndex = new Map<number, number>();
	/** Calls the VM issued so far; its call IDs are 1, 2, ... */
	private issued = 0;
	/** Replay: results of journaled calls, ready to deliver in journal order. */
	private readonly ready = new Map<number, CodemodeOutcome>();
	/** Replay: calls the journal does not have, admitted once replay is done. */
	private held: CodemodeHostCall[] = [];
	/** Live: finished calls waiting for their journal commit. */
	private queue: { id: number; at: number; outcome: CodemodeOutcome; global?: JournalEntry["global"] }[] = [];
	/** Acknowledged counts to record, by result number (0: the script's first run). */
	private readonly acks = new Map<number, number>();
	private committing = false;
	/** Set once the call decided an outcome other than the script's own (divergence, mismatch) or failed. */
	private ended: ToolExecutionResult | undefined;
	private failure: unknown;
	/** `models.classify()`/`generateImages()` calls in flight, under an AIMD window. */
	private readonly modelCalls = new ModelCallWindow();
	/** Images `models.generateImages()` returned, to notice a script that never shows them. */
	private generatedImages = 0;
	/** The script's tool calls for `details`, by VM call ID. */
	private readonly rows = new Map<number, CodemodeNestedCall>();
	/** Only the first few truncated calls in call order, even if they finish (or replay) in another order. */
	private readonly truncations: { id: number; message: string }[] = [];
	private truncatedCalls = 0;
	/** Resolves once the VM's fingerprint is checked or recorded; nothing is delivered or admitted before. */
	private gate!: Promise<void>;
	private openGate!: () => void;

	constructor(options: CodemodeToolOptions, api: ToolExecutionApi, context: Context) {
		this.options = options;
		this.api = api;
		this.context = context;
		this.gate = new Promise((resolve) => {
			this.openGate = resolve;
		});
	}

	async execute(source: string): Promise<ToolExecutionResult> {
		const { code, options: sourceOptions } = parseCodemodeSource(source);
		const { api, context } = this;
		const agent = await api.agent(context);
		const tools: DeclaredTool[] = agent.callable.map((tool) => ({
			name: tool.name,
			jsName: toCodemodeIdentifier(tool.name),
			description: sampleOf(tool),
			...(tool.structuredOutputSchema === undefined ? {} : { structured: true as const }),
			...(tool.name.startsWith(CODEMODE_INTERNAL_PREFIX) ? { hidden: true as const } : {}),
		}));
		const callable = agent.callable.filter((tool) => !tool.name.startsWith(CODEMODE_INTERNAL_PREFIX));
		const models = this.options.models === false ? [] : [...CATALOG_GLOBALS, ...Object.keys(MODEL_CALLS)];
		const globals = [
			...DISCOVERY_GLOBALS.map((name) => ({ name, spread: true })),
			...models.map((name) => ({ name, spread: true })),
			...(this.options.globals ?? []).map((global) => ({ name: global.name, spread: global.spread === true })),
		];
		const toolNamespaces = namespacesOf(agent.extensions);
		const namespaces: Start["namespaces"] = declaredNamespaces(agent.extensions).map((namespace) => ({
			name: namespace.name,
			description: namespace.description,
			...(namespace.instructions === undefined ? {} : { instructions: namespace.instructions }),
			tools: callable
				.filter((tool) => toolNamespaces.get(tool.name)?.name === namespace.name)
				.map((tool) => tool.name),
		}));
		const now = api.now();
		const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
		type Found =
			| { kind: "done"; done: ToolExecutionResult }
			| { kind: "started"; start: Start; journal: JournalEntry[]; firstIssued: number | undefined; rerun: boolean };
		const found = await api.commit(async (tx): Promise<Found> => {
			const run = await tx.doc(CodemodeRunDoc, api.taskId);
			if (run.result !== undefined)
				return { kind: "done", done: copyJson(run.result as JsonValue) as ToolExecutionResult };
			const rerun = run.start !== undefined;
			if (run.start === undefined) {
				const store = await tx.doc(CodemodeStoreDoc, api.conversationId);
				const timeout = sourceOptions.timeoutMs;
				run.start = {
					version: CODEMODE_MODULE_VERSION,
					startedAt: now,
					seed,
					...(timeout === undefined ? {} : { deadline: now + timeout }),
					tools,
					namespaces,
					globals,
					maxOutputTokens: sourceOptions.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
					store: copyJson(store.values as JsonValue) as Record<string, JsonValue>,
				};
			}
			const journal = await tx.doc(CodemodeJournalDoc, api.taskId);
			return {
				kind: "started",
				start: copyJson(run.start as unknown as JsonValue) as unknown as Start,
				journal: copyJson(journal.entries as unknown as JsonValue) as unknown as JournalEntry[],
				firstIssued: journal.firstIssued,
				rerun,
			};
		}, context);
		if (found.kind === "done") return found.done;
		this.start = found.start;
		this.replayed = found.journal;
		this.replayIndex = new Map(found.journal.map((entry, index) => [entry.id, index]));
		this.journalLength = found.journal.length;
		this.replaying = found.journal.length > 0;
		this.rerun = found.rerun;
		this.firstIssued = found.firstIssued;
		// A loop, not spread arguments: a journal can hold more entries than a call takes arguments.
		this.durableIssued = found.journal.reduce(
			(max, entry) => Math.max(max, entry.issuedAfter ?? 0),
			found.firstIssued ?? 0,
		);

		if (this.start.version !== CODEMODE_MODULE_VERSION) {
			return this.decide(
				errorResult(
					`The script cannot resume: it started under code mode version ${this.start.version}, this is ${CODEMODE_MODULE_VERSION}.`,
				),
			);
		}
		const remaining = this.start.deadline === undefined ? undefined : this.start.deadline - this.api.now();
		if (remaining !== undefined && remaining <= 0) {
			return this.decide(errorResult(`Script timed out: its deadline passed while it was interrupted.`));
		}

		const onAbort = () => this.controller.abort(context.abortSignal?.reason);
		context.abortSignal?.addEventListener("abort", onAbort, { once: true });
		if (context.abortSignal?.aborted) onAbort();
		try {
			this.run = this.options.sandbox.start(code, {
				startedAt: this.start.startedAt,
				seed: this.start.seed,
				tools: this.start.tools.filter((tool) => tool.hidden !== true),
				globals: this.start.globals,
				store: this.start.store,
				signal: this.controller.signal,
				...(remaining === undefined ? {} : { timeoutMs: remaining }),
				onStarted: (fingerprint) => void this.checkFingerprint(fingerprint),
				onCall: (call) => this.onCall(call),
				onIdle: (seq, issued) => this.onIdle(seq, issued),
			});
			const result = await this.run.result;
			if (this.failure !== undefined) throw this.failure;
			if (this.ended !== undefined) return this.ended;
			context.abortSignal?.throwIfAborted();
			// Aborted, but not by this call: the host closed the sandbox, for example while shutting down before closing the
			// Harness. That decides nothing about the script: store nothing and end with this invocation, so a later attempt
			// replays it.
			if (!result.ok && result.error.kind === "aborted" && !this.controller.signal.aborted) {
				await new Promise<void>((resolve) => {
					if (context.abortSignal === undefined || context.abortSignal.aborted) resolve();
					else context.abortSignal.addEventListener("abort", () => resolve(), { once: true });
				});
				context.abortSignal?.throwIfAborted();
				throw new Error("The code mode sandbox was closed while the script ran");
			}
			// A replay that ends where the live run went on is a divergence (design §4.3).
			const during = result.during;
			// Within the replayed part, the first run included: a rerun without journal entries replays that much too.
			if (this.rerun && during !== undefined && during.seq <= this.replayed.length) {
				// The live run went on: it acknowledged that result, or it made a call that later results answer, which the
				// replay never made.
				const continued =
					(during.seq === 0
						? this.replayed.length > 0 || this.firstIssued !== undefined
						: this.replayed[during.seq - 1]?.issuedAfter !== undefined) ||
					this.replayed.slice(during.seq).some((entry) => entry.id > during.issued);
				if (continued) {
					return this.decide(
						errorResult(
							`The script took a different path when resumed after a restart: it ended after result ${during.seq}, where it went on before.`,
						),
					);
				}
			}
			return this.complete(result);
		} finally {
			context.abortSignal?.removeEventListener("abort", onAbort);
		}
	}

	/** Store an outcome the call decided, and end the VM if it runs; returns the outcome. */
	private async decide(decided: ToolExecutionResult): Promise<ToolExecutionResult> {
		const result = { ...decided, details: this.details() as unknown as JsonValue };
		await this.api.commit(async (tx) => {
			const run = await tx.doc(CodemodeRunDoc, this.api.taskId);
			run.result ??= copyJson(result as unknown as JsonValue, { omitUndefinedProperties: true }) as JsonObject;
		}, this.context);
		return result;
	}

	/** End the call with `message`: store it as the outcome, then stop the VM with an error the script cannot catch. */
	private diverge(message: string): void {
		if (this.ended !== undefined || this.failure !== undefined) return;
		const result = errorResult(`The script took a different path when resumed after a restart: ${message}`);
		this.ended = result;
		this.decide(result).then(
			() => this.controller.abort(new Error(message)),
			(error: unknown) => this.fail(error),
		);
	}

	/** Whether nothing more may happen: the run has its outcome, or the call decided or failed. */
	private get stopped(): boolean {
		return this.ended !== undefined || this.failure !== undefined || this.run?.finished === true;
	}

	private fail(error: unknown): void {
		if (this.failure !== undefined) return;
		this.failure = error;
		this.controller.abort(error);
	}

	/** The script's own outcome, stored with its store writes in one transaction. */
	private async complete(result: CodemodeResult): Promise<ToolExecutionResult> {
		const details = this.details();
		const diagnostics: ToolDiagnostic[] = this.truncations.map(({ message }) => ({
			severity: "warn",
			code: "nested_output_truncated",
			message,
		}));
		const omitted = this.truncatedCalls - diagnostics.length;
		if (omitted > 0)
			diagnostics.push({
				severity: "warn",
				code: "nested_output_truncated",
				message: `Additional nested calls with truncated output: ${omitted}.`,
			});
		const formatted = await formatResult(result, {
			generatedImages: this.generatedImages,
			wallMs: this.api.now() - this.start.startedAt,
			maxOutputTokens: this.start.maxOutputTokens,
			calls: details.calls,
			limits: OUTPUT_LIMITS,
			write: this.outputFiles(),
		});
		const tool: ToolExecutionResult = {
			output: formatted.content,
			isError: !result.ok,
			...(diagnostics.length > 0 ? { diagnostics } : {}),
			details: {
				...details,
				...(formatted.fullOutputPath === undefined ? {} : { fullOutputPath: formatted.fullOutputPath }),
			} as unknown as JsonValue,
		};
		const writes = result.ok ? result.storeWrites : undefined;
		return this.api.commit(async (tx) => {
			const run = await tx.doc(CodemodeRunDoc, this.api.taskId);
			if (run.result !== undefined) return run.result as ToolExecutionResult;
			run.result = copyJson(tool as unknown as JsonValue, { omitUndefinedProperties: true }) as JsonObject;
			if (writes !== undefined && (Object.keys(writes.set).length > 0 || writes.delete.length > 0)) {
				const store = await tx.doc(CodemodeStoreDoc, this.api.conversationId);
				for (const key of writes.delete) delete store.values[key];
				for (const [key, value] of Object.entries(writes.set)) store.values[key] = value as JsonValue;
			}
			return tool;
		}, this.context);
	}

	/** Writes the result's files under fixed names into the run's output directory, so a rerun overwrites them. */
	private outputFiles(): OutputFile {
		const env = this.api.env;
		let directory: Promise<string> | undefined;
		return async (name, data) => {
			if (env === undefined) return { kind: "failed", error: "no execution environment" };
			try {
				directory ??= this.outputDir(env);
				const path = `${await directory}/${name}`;
				const written = await env.writeFile(path, data, this.context);
				return written.ok ? { kind: "saved", path } : { kind: "failed", error: written.error.message };
			} catch (error) {
				return { kind: "failed", error: errorMessage(error) };
			}
		};
	}

	/** The run's output directory: the recorded one, else a new temp directory, recorded before any file is written. */
	private async outputDir(env: ExecutionEnv): Promise<string> {
		const recorded = await this.api.commit(
			async (tx) => (await tx.doc(CodemodeRunDoc, this.api.taskId)).outputDir,
			this.context,
		);
		if (recorded !== undefined) return recorded;
		const created = await env.createTempDir("nycode-codemode-", this.context);
		if (!created.ok) throw new Error(created.error.message);
		return this.api.commit(async (tx) => {
			const run = await tx.doc(CodemodeRunDoc, this.api.taskId);
			run.outputDir ??= created.value;
			return run.outputDir!;
		}, this.context);
	}

	private async checkFingerprint(fingerprint: string): Promise<void> {
		const recorded = this.start.fingerprint;
		if (recorded !== undefined) {
			if (recorded !== fingerprint) {
				this.ended = errorResult(
					`The script cannot resume: the sandbox changed since it started (${recorded} -> ${fingerprint}).`,
				);
				await this.decide(this.ended).catch((error: unknown) => this.fail(error));
				this.controller.abort(new Error("Sandbox fingerprint changed"));
				return;
			}
		} else {
			try {
				await this.api.commit(async (tx) => {
					const run = await tx.doc(CodemodeRunDoc, this.api.taskId);
					if (run.start !== undefined) run.start.fingerprint = fingerprint;
				}, this.context);
			} catch (error) {
				this.fail(error);
				return;
			}
		}
		this.openGate();
		// Nothing was delivered before the gate: start now. A rerun without a journal releases its calls at the
		// script's first acknowledgment instead.
		if (this.replaying) this.deliverReplayed();
		else if (!this.rerun) void this.release();
	}

	private onCall(made: CodemodeHostCall): void {
		if (this.stopped) return;
		const call = asToolCall(made);
		if (call.target === "tool") this.started(call);
		this.issued = Math.max(this.issued, call.id);
		const index = this.replaying ? (this.replayIndex.get(call.id) ?? -1) : -1;
		if (index === -1) {
			if (this.released) {
				this.waiting.push(call);
				this.launchCovered();
			} else this.held.push(call);
			return;
		}
		const entry = this.replayed[index]!;
		if (entry.global !== undefined) {
			if (call.target !== "global" || call.name !== entry.global.name || !sameJson(call.args, entry.global.args)) {
				this.diverge(`call ${call.id} is ${describe(call)}, but was a call to ${entry.global.name}`);
				return;
			}
			this.ready.set(call.id, entry.global.outcome as CodemodeOutcome);
			void this.gate.then(() => this.deliverReplayed());
			return;
		}
		if (call.target !== "tool") {
			this.diverge(`call ${call.id} is ${describe(call)}, but was a tool call`);
			return;
		}
		void this.gate
			.then(() => this.callTool(call))
			.then(
				(outcome) => {
					this.ready.set(call.id, outcome);
					this.deliverReplayed();
				},
				(error: unknown) => {
					if (this.stopped) return;
					if (this.context.abortSignal?.aborted) this.fail(error);
					// The key names another tool or other arguments.
					else this.diverge(`call ${call.id} is ${describe(call)}: ${errorMessage(error)}`);
				},
			);
	}

	/** Replay: deliver journaled results in journal order, each once the VM has issued its call. */
	private deliverReplayed(): void {
		while (this.nextReplayed < this.replayed.length && !this.stopped) {
			const entry = this.replayed[this.nextReplayed]!;
			const outcome = this.ready.get(entry.id);
			if (entry.id > this.issued || outcome === undefined) return;
			this.ready.delete(entry.id);
			this.nextReplayed++;
			this.run.deliver(this.nextReplayed, entry.at, entry.id, outcome);
		}
	}

	private onIdle(seq: number, issued: number): void {
		if (this.stopped) return;
		// A count an earlier attempt recorded must match; a missing one is recorded now.
		if (this.rerun && seq <= this.replayed.length) {
			const recorded = seq === 0 ? this.firstIssued : this.replayed[seq - 1]!.issuedAfter;
			if (recorded !== undefined && recorded !== issued) {
				this.diverge(
					seq === 0
						? `its first run made ${issued} calls, where it had made ${recorded}`
						: `after result ${seq} it had made ${issued} calls, where it had made ${recorded}`,
				);
				return;
			}
		}
		this.acks.set(seq, issued);
		if (!this.replaying) {
			// A rerun without a journal: every call an earlier attempt could have admitted is made by now.
			if (seq === 0 && this.rerun) void this.release();
			// Committed at once when the script has processed everything delivered: calls it made wait for it, and a script
			// waiting on a long call is where a restart usually finds it. Otherwise with the next commit; the VM catches up
			// without waiting on anything.
			if (seq === this.journalLength) void this.pump();
			return;
		}
		// Caught up: the VM processed everything delivered and waits.
		if (seq !== this.nextReplayed) return;
		const next = this.replayed[seq];
		if (next !== undefined) {
			if (next.id > issued) this.diverge(`it waits without making call ${next.id}, which it made before`);
			return;
		}
		// The last replayed result is acknowledged: continue live, admitting the calls the journal did not have once their
		// count is committed.
		this.replaying = false;
		void this.pump();
		void this.release();
	}

	/**
	 * Let the held calls launch, and later live calls, each once its issued count is committed. On a rerun, an earlier
	 * attempt may have admitted some of them under their keys, as other calls: when the replay releases (idle after the
	 * last journaled result, or after its first run without a journal) its counts matched every recorded one, so it has
	 * made every call an earlier attempt could have admitted. All held calls are checked first, whatever their target,
	 * and a divergence launches none. Calls made after this are new.
	 */
	private async release(): Promise<void> {
		await this.gate;
		if (this.stopped || this.released) return;
		const calls = this.held.splice(0);
		if (this.rerun) {
			for (const call of calls) {
				let other: string | undefined;
				try {
					other = await this.earlier(call);
				} catch (error) {
					this.fail(error);
					return;
				}
				if (this.stopped) return;
				if (other !== undefined) {
					this.diverge(`call ${call.id} is ${describe(call)}, but was ${other}`);
					return;
				}
			}
		}
		this.released = true;
		this.waiting.push(...calls, ...this.held.splice(0));
		this.launchCovered();
	}

	/** Launch the waiting calls whose issued count is committed. */
	private launchCovered(): void {
		if (!this.released || this.stopped) return;
		const covered = this.waiting.filter((call) => call.id <= this.durableIssued);
		if (covered.length === 0) return;
		this.waiting = this.waiting.filter((call) => call.id > this.durableIssued);
		for (const call of covered) this.launch(call);
	}

	/** The call an earlier attempt made under this call's key, when it is another one: another target, tool, or arguments. */
	private async earlier(call: CodemodeHostCall): Promise<string | undefined> {
		const { api, context } = this;
		const taskId = (await api.snapshot(NestedCallDoc, api.taskId, `c${call.id}`, context))?.taskId;
		if (taskId === undefined) return undefined;
		const input = (await api.getTask(taskId, context))?.input as ToolTaskInput | undefined;
		if (input?.kind !== "nested") return undefined;
		const made = input.call;
		if (call.target === "tool" && made.name === call.name && sameJson(made.arguments, call.args ?? {}))
			return undefined;
		return `tools.${made.name}(${JSON.stringify(made.arguments)})`;
	}

	/** Run one live call and journal its result. */
	private launch(call: CodemodeHostCall): void {
		if (this.stopped) return;
		const running: Promise<{ outcome: CodemodeOutcome; global?: JournalEntry["global"] }> =
			call.target === "tool"
				? this.callTool(call).then((outcome) => ({ outcome }))
				: this.callGlobal(call).then((outcome) => ({
						outcome,
						global: {
							name: call.name,
							...(call.args === undefined ? {} : { args: call.args as JsonValue }),
							outcome: outcome as JsonObject,
						},
					}));
		running.then(
			(done) => {
				// A result after the outcome is decided has nowhere to go, and the call's API has ended.
				if (this.stopped) return;
				this.queue.push({ id: call.id, at: this.api.now(), ...done });
				void this.pump();
			},
			(error: unknown) => {
				// Stopped meanwhile: the outcome is decided, or a waiting model call gave up.
				if (this.stopped) return;
				if (this.context.abortSignal?.aborted) this.fail(error);
				// A key an earlier attempt admitted with another tool or other arguments: this attempt took another path.
				else this.diverge(`call ${call.id} is ${describe(call)}: ${errorMessage(error)}`);
			},
		);
	}

	private async callTool(call: CodemodeHostCall): Promise<CodemodeOutcome> {
		// Passed as the script gave them; validation reports arguments that are not an object.
		const args = (call.args ?? {}) as JsonObject;
		const model = call.name.startsWith(CODEMODE_INTERNAL_PREFIX);
		let observedEpoch = 0;
		if (model) {
			observedEpoch = await this.modelCalls.acquire(() => this.stopped);
			// The call may have stopped while this one waited: a finished script admits no new paid call.
			if (this.stopped) {
				this.modelCalls.release();
				throw new Error("The script has ended");
			}
		}
		let result: NestedToolExecutionResult;
		try {
			result = await this.api.executeTool(call.name, args, this.context, { key: `c${call.id}` });
		} finally {
			if (model) this.modelCalls.release();
		}
		if (call.name === GENERATE_IMAGES_TOOL) this.generatedImages += countImages(result.structuredOutput);
		const structured = this.start.tools.find((tool) => tool.name === call.name)?.structured === true;
		// A structured tool's preview may be cut even though its value for scripts is complete.
		if (!structured && result.diagnostics.length > 0 && !this.stopped) this.noteTruncation(call, result.diagnostics);
		const outcome = outcomeOf(call.name, structured, result);
		this.finishRow(call.id, outcome, result);
		if (model) {
			const structuredErr =
				typeof result.structuredOutput === "object" && result.structuredOutput !== null
					? (result.structuredOutput as { errorMessage?: unknown }).errorMessage
					: undefined;
			const errText = !result.isError
				? undefined
				: typeof structuredErr === "string"
					? structuredErr
					: !outcome.ok
						? outcome.message
						: result.diagnostics.map((d) => d.message).join("\n");
			this.modelCalls.feedback(observedEpoch, errText);
			if (errText !== undefined && this.options.stopOnModelAuthFailure === true && isModelCallAuthStop(errText)) {
				this.stopOnProviderAuthFailure(errText);
			}
		}
		return outcome;
	}

	/** The script made a tool call: its row appears, running, also while it waits to launch. */
	private started(call: CodemodeHostCall): void {
		if (this.rows.has(call.id)) return;
		const args = call.args === undefined ? "" : (JSON.stringify(call.args) ?? "");
		const name = call.name.startsWith(CODEMODE_INTERNAL_PREFIX)
			? call.name.slice(CODEMODE_INTERNAL_PREFIX.length)
			: call.name;
		this.rows.set(call.id, { id: call.id, name, args: cut(args, ARGS_PREVIEW_CHARS), status: "running" });
	}

	/** A tool call ended: its row gets its status, duration, and error. */
	/** The call ended: an error result is an error row, also when the script got its value (bash's nonzero exit). */
	private finishRow(id: number, outcome: CodemodeOutcome, result: NestedToolExecutionResult): void {
		const row = this.rows.get(id);
		if (row === undefined) return;
		row.status = result.isError ? "error" : "ok";
		if (result.durationMs !== undefined) row.durationMs = result.durationMs;
		const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
		const error = !outcome.ok ? outcome.message : errors.map((diagnostic) => diagnostic.message).join("\n");
		if (result.isError && error !== "") row.error = cut(error, ERROR_PREVIEW_CHARS);
	}

	/** Keep the tool's own truncation and spill notices off the script value and on the outer result. */
	private noteTruncation(call: CodemodeHostCall, diagnostics: readonly ToolDiagnostic[]): void {
		const truncated = diagnostics.find((note) => note.code === "truncated");
		if (truncated === undefined) return;
		this.truncatedCalls++;
		if (this.truncations.length === MAX_TRUNCATION_EXAMPLES) {
			if (call.id > this.truncations[MAX_TRUNCATION_EXAMPLES - 1]!.id) return;
			this.truncations.pop();
		}
		const spill = diagnostics.find((note) => note.code === "full_output");
		let message = cut(`tools.${toCodemodeIdentifier(call.name)}: ${truncated.message}`, MAX_TRUNCATION_MESSAGE_CHARS);
		if (spill !== undefined) message += `\n${cut(spill.message, MAX_TRUNCATION_MESSAGE_CHARS)}`;
		this.truncations.push({ id: call.id, message });
		this.truncations.sort((a, b) => a.id - b.id);
	}

	/** The rows in call order; calls still running when the script ended were cancelled. */
	private details(): CodemodeToolDetails {
		const calls = [...this.rows.values()]
			.sort((a, b) => a.id - b.id)
			.map((row) => (row.status === "running" ? { ...row, status: "cancelled" as const } : row));
		return { calls };
	}

	private async callGlobal(call: CodemodeHostCall): Promise<CodemodeOutcome> {
		const discovery = (DISCOVERY_GLOBALS as readonly string[]).includes(call.name);
		const catalog = (CATALOG_GLOBALS as readonly string[]).includes(call.name);
		const global =
			discovery || catalog ? undefined : this.options.globals?.find((candidate) => candidate.name === call.name);
		if (!discovery && !catalog && global === undefined) return { ok: false, message: `Unknown global ${call.name}` };
		try {
			// `undefined` stays undefined: the journal omits the value, and a replay resolves with undefined again.
			const value = discovery
				? discover(this.start, call)
				: catalog
					? await catalogCall(call.name, call.args, this.api.models, this.context)
					: await global!.execute(call.args, this.api, this.context);
			return { ok: true, value };
		} catch (error) {
			if (this.context.abortSignal?.aborted) throw error;
			return { ok: false, message: errorMessage(error) };
		}
	}

	private stopOnProviderAuthFailure(errText: string): void {
		if (this.ended !== undefined || this.failure !== undefined) return;
		const result = errorResult(`ProviderStop: unrecoverable model authentication/catalog failure: ${errText}`);
		this.ended = result;
		this.decide(result).then(
			() => {
				this.modelCalls.wakeAll();
				this.controller.abort(new Error(errText));
			},
			(error: unknown) => this.fail(error),
		);
	}

	/**
	 * Journal finished calls and acknowledged counts in one commit, then deliver the calls and launch the calls the
	 * counts cover; one commit in flight at a time, so what arrives meanwhile goes into the next.
	 */
	private async pump(): Promise<void> {
		if (this.committing || this.stopped) return;
		if (this.queue.length === 0 && this.acks.size === 0) return;
		this.committing = true;
		const batch = this.queue.splice(0);
		const acks = [...this.acks];
		this.acks.clear();
		try {
			await this.api.commit(async (tx) => {
				const journal = await tx.doc(CodemodeJournalDoc, this.api.taskId);
				for (const [seq, issued] of acks) {
					if (seq === 0) journal.firstIssued ??= issued;
					else {
						const entry = journal.entries[seq - 1];
						if (entry !== undefined && entry.issuedAfter === undefined) entry.issuedAfter = issued;
					}
				}
				for (const item of batch) {
					const entry = {
						id: item.id,
						at: item.at,
						...(item.global === undefined ? {} : { global: item.global }),
					};
					journal.entries.push(
						copyJson(entry as unknown as JsonValue, { omitUndefinedProperties: true }) as unknown as JournalEntry,
					);
				}
			}, this.context);
		} catch (error) {
			this.fail(error);
			return;
		}
		for (const [, issued] of acks) this.durableIssued = Math.max(this.durableIssued, issued);
		for (const item of batch) {
			this.journalLength++;
			if (!this.run.finished) this.run.deliver(this.journalLength, item.at, item.id, item.outcome);
		}
		this.launchCovered();
		this.committing = false;
		void this.pump();
	}
}

/** A script's call of `models.classify()` or `models.generateImages()` as the call of its internal tool. */
function asToolCall(call: CodemodeHostCall): CodemodeHostCall {
	const tool = call.target === "global" ? MODEL_CALLS[call.name] : undefined;
	if (tool === undefined) return call;
	const [model, context] = Array.isArray(call.args) ? call.args : [];
	return { id: call.id, target: "tool", name: tool, args: { model: model ?? null, context: context ?? null } };
}

/** Image blocks in a `models.generateImages()` result. */
function countImages(value: unknown): number {
	const output = typeof value === "object" && value !== null ? (value as { output?: unknown }).output : undefined;
	return Array.isArray(output) ? output.filter((item) => (item as { type?: unknown })?.type === "image").length : 0;
}

function describe(call: CodemodeHostCall): string {
	return `${call.target === "tool" ? "tools." : ""}${call.name}(${JSON.stringify(call.args) ?? ""})`;
}

/** Structural JSON equality; key order does not matter. */
function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i]))
		);
	}
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) && sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
		)
	);
}
