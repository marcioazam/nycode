/**
 * Runs one codemode script in the sandbox. Split from tool.ts and loaded through
 * execute.lazy.ts so the sandbox runtime only loads when a script runs.
 */

import type { AgentToolCallOutcome, AgentToolResult } from "@nycode/agent-core";
import type { ImageContent, Usage } from "@nycode/ai";
import {
	type CodemodeResult,
	CodemodeSandbox,
	type CodemodeTool,
	loadQuickJSWasm,
	parseCodemodeSource,
	renderToolSample,
} from "@nycode/codemode";
import { getCodemodeWorkerSpecifier, getQuickJSWasmPath } from "../../config.ts";
import { hoistNestedImages, payloadPrelude, preflightPayloads } from "../../core/codemode/payloads.ts";
import { callKey, SPECULATIVE_TOOLS, speculate, speculationHost } from "../../core/codemode/speculation.ts";
import type { ExtensionToolContext } from "../../core/extensions/types.ts";
import { combineUsage } from "../../core/session/usage-totals.ts";
import { getCodemodeCallableTools, toCodemodeDeclaration } from "./execute/declarations.ts";
import { createDiscoveryGlobals } from "./execute/discovery-globals.ts";
import { createModelGlobals } from "./execute/model-globals.ts";
import {
	DEFAULT_MAX_OUTPUT_TOKENS,
	ERROR_PREVIEW_CHARS,
	formatError,
	formatOutput,
	joinAdjacentText,
	previewArgs,
	saveImages,
	textOf,
	toScriptValue,
	truncateOutput,
	truncateText,
	valueText,
} from "./execute/output.ts";
import { CODEMODE_STORE_ENTRY_TYPE, readCodemodeStore } from "./execute/store.ts";
import {
	CODEMODE_MEMORY_LIMIT_BYTES,
	CODEMODE_WORKER_WAIT_MS,
	defaultCodemodeTimeoutMs,
	maxCodemodeWorkers,
	releaseCodemodeWorker,
	reserveCodemodeWorker,
} from "./execute/worker-pool.ts";
import { blankLiterals, codemodePrecheckEnabled, precheckToolReads } from "./precheck.ts";
import type { CodemodeNestedCall, CodemodeToolDetails, CodemodeToolInput, CodemodeToolOptions } from "./tool.ts";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Run one script. Without a session context (a plain Agent or a direct call) scripts cannot call
 * tools, `store()` starts empty, and writes are dropped.
 */
export async function executeCodemode(
	toolCallId: string,
	input: CodemodeToolInput,
	signal: AbortSignal | undefined,
	onUpdate: ((result: AgentToolResult<CodemodeToolDetails>) => void) | undefined,
	ctx: ExtensionToolContext | undefined,
	options: CodemodeToolOptions = {},
): Promise<AgentToolResult<CodemodeToolDetails>> {
	const startedAt = performance.now();
	const parsed = parseCodemodeSource(input.code);
	const sourceOptions = parsed.options;
	const payloads = options.payloads ? input.payloads : undefined;
	const code = payloads ? payloadPrelude(payloads) + parsed.code : parsed.code;
	// Images nested tools return (experimental.codemodeV2): kept out of the VM and appended to the result.
	const hoisted: ImageContent[] = [];
	const calls: CodemodeNestedCall[] = [];
	// Usage of the script's `models.*` calls. Nested tool calls report theirs through the session.
	let modelUsage: Usage | undefined;
	// Images returned by `models.generateImages()`, to notice a script that never shows them.
	let generatedImages = 0;
	const addGeneratedImages = (count: number) => {
		generatedImages += count;
	};
	const addModelUsage = (usage: Usage) => {
		modelUsage = modelUsage ? combineUsage(modelUsage, usage) : usage;
	};

	const snapshot = (): CodemodeToolDetails => ({ calls: calls.map((call) => ({ ...call })) });
	const publish = () => onUpdate?.({ content: [], details: snapshot() });
	// Show the script as running before its first nested call, so the row's timer starts.
	publish();

	const callable = ctx ? getCodemodeCallableTools(ctx.tools) : [];
	const payloadCheck = payloads ? preflightPayloads(blankLiterals(parsed.code), payloads) : { kind: "ok" as const };
	const unknownTool =
		payloadCheck.kind === "missing_payload_key"
			? `payloads.${payloadCheck.key} (line ${payloadCheck.line}) is not a key of the call's payloads (${Object.keys(payloads ?? {}).join(", ") || "none"}).`
			: codemodePrecheckEnabled()
				? precheckToolReads(
						parsed.code,
						callable.map((tool) => tool.name),
					)
				: undefined;
	if (unknownTool !== undefined) {
		const waited = ((performance.now() - startedAt) / 1000).toFixed(1);
		return {
			content: [
				{ type: "text", text: `Script failed\nWall time ${waited} seconds\nOutput:\n` },
				{ type: "text", text: `Script error:\n${unknownTool}\n\nThe script did not start.` },
			],
			details: snapshot(),
			isError: true,
		};
	}

	const speculationController = new AbortController();
	const onParentAbort = () => speculationController.abort(signal?.reason);
	if (signal?.aborted) {
		speculationController.abort(signal.reason);
	} else {
		signal?.addEventListener("abort", onParentAbort, { once: true });
	}

	let result: CodemodeResult;
	try {
		// experimental.codemodeV2: literal read-only calls start now, alongside the sandbox's start-up (audit finding 16).
		let epoch = 0;
		const host = options.payloads && ctx ? speculationHost(ctx, speculationController.signal) : undefined;
		const speculation = host
			? speculate(parsed.code, blankLiterals(parsed.code), new Set(callable.map((tool) => tool.name)), host)
			: undefined;
		// ALL_TOOLS entries carry the declaration.
		const guidelines = options.getToolGuidelines?.();
		const samples = new Map(
			callable.map((tool) => [tool.name, renderToolSample(toCodemodeDeclaration(tool, guidelines?.get(tool.name)))]),
		);
		const sandboxTools: CodemodeTool[] = callable.map((tool) => {
			const sample = samples.get(tool.name);
			return {
				name: tool.name,
				...(sample !== undefined ? { description: sample } : {}),
				execute: async (args, { signal: callSignal }) => {
					const record: CodemodeNestedCall = {
						id: `${toolCallId}/?`,
						name: tool.name,
						args: previewArgs(args),
						status: "running",
					};
					calls.push(record);
					publish();
					const callStartedAt = performance.now();
					// Only tools from ctx.tools are callable, so ctx is set here.
					if (!ctx) throw new Error("Tool calls need a session");
					const readOnly = SPECULATIVE_TOOLS.has(tool.name);
					const taken =
						speculation && host && readOnly && isPlainRecord(args)
							? speculation.take(callKey(tool.name, args), epoch, host.policy(), host.stampOf(tool.name, args))
							: undefined;
					// A call that may change files makes every earlier speculative result stale.
					if (!readOnly) epoch++;
					let outcome: AgentToolCallOutcome;
					try {
						outcome =
							taken?.kind === "hit"
								? await taken.result
								: await ctx.executeTool(tool.name, args, { signal: callSignal });
					} catch (error) {
						record.durationMs = performance.now() - callStartedAt;
						record.status = callSignal.aborted ? "cancelled" : "error";
						record.error = truncateText(
							error instanceof Error ? error.message : String(error),
							ERROR_PREVIEW_CHARS,
						);
						publish();
						throw error;
					}
					record.id = outcome.toolCall.id;
					record.durationMs = performance.now() - callStartedAt;
					if (outcome.isError) {
						record.status = callSignal.aborted ? "cancelled" : "error";
						record.error = truncateText(
							textOf(outcome.result) || `Tool "${tool.name}" failed`,
							ERROR_PREVIEW_CHARS,
						);
					} else {
						record.status = "ok";
					}
					publish();
					if (options.payloads && !tool.outputSchema && !outcome.isError)
						return hoistNestedImages(tool.name, outcome.result.content, hoisted);
					return toScriptValue(tool, outcome);
				},
			};
		});

		// The wait for a worker counts toward the script's deadline.
		const deadline = sourceOptions.timeoutMs ?? defaultCodemodeTimeoutMs();
		const waitStartedAt = performance.now();
		const admission = await reserveCodemodeWorker(signal, Math.min(deadline, CODEMODE_WORKER_WAIT_MS));
		const waitedMs = performance.now() - waitStartedAt;
		if (admission !== "reserved") {
			const waited = ((performance.now() - startedAt) / 1000).toFixed(1);
			const reason = signal?.reason;
			const error =
				admission === "aborted"
					? `Script aborted: ${reason instanceof Error ? reason.message : "Execution aborted"}`
					: deadline <= CODEMODE_WORKER_WAIT_MS
						? `Script timed out: Execution timed out after ${deadline} ms while waiting for a free codemode worker`
						: `No codemode worker became free within ${CODEMODE_WORKER_WAIT_MS / 1000} seconds. All ${maxCodemodeWorkers()} workers, shared by every session in this process, are held by other scripts. Retry after they finish.`;
			return {
				content: [
					{ type: "text", text: `Script failed\nWall time ${waited} seconds\nOutput:\n` },
					{ type: "text", text: `Script error:\n${error}\n\nThe script did not start.` },
				],
				details: snapshot(),
				isError: true,
			};
		}
		// The reservation covers the one worker this script starts. A launch that resumes after the result
		// settled finds it released and starts no worker.
		let reserved = true;

		let sandbox: CodemodeSandbox | undefined;
		const workerUrl = getCodemodeWorkerSpecifier();
		try {
			sandbox = new CodemodeSandbox({
				tools: sandboxTools,
				globals: [
					...createDiscoveryGlobals(callable, samples, options),
					...(options.models && ctx
						? createModelGlobals(
								ctx.modelRegistry,
								toolCallId,
								ctx.sessionManager.getSessionId(),
								calls,
								publish,
								addModelUsage,
								addGeneratedImages,
							)
						: []),
				],
				timeoutMs: Math.max(1, Math.round(deadline - waitedMs)),
				memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES,
				wasm: loadQuickJSWasm(getQuickJSWasmPath()),
				...(workerUrl !== undefined ? { workerUrl } : {}),
				acquireWorker: () => {
					if (!reserved) throw new Error("The script already settled");
					// From here the sandbox releases the slot when the worker actually exits.
					reserved = false;
					return releaseCodemodeWorker;
				},
			});
			const store = ctx ? readCodemodeStore(ctx.sessionManager.getBranch()) : {};
			result = await sandbox.execute(code, { ...(signal !== undefined ? { signal } : {}), store });
		} finally {
			await sandbox?.close();
			if (reserved) {
				reserved = false;
				releaseCodemodeWorker();
			}
		}
	} finally {
		signal?.removeEventListener("abort", onParentAbort);
		speculationController.abort();
	}

	// Calls still marked running were cut off by the script ending, a timeout, or an abort.
	for (const call of calls) {
		if (call.status === "running") call.status = "cancelled";
	}

	const scriptOutput = [...result.output];
	if (result.ok) {
		const { set, delete: deleted } = result.storeWrites;
		if (Object.keys(set).length > 0 || deleted.length > 0) {
			options.appendEntry?.(CODEMODE_STORE_ENTRY_TYPE, { set, delete: deleted });
		}
		// Nycode extension: a returned value is appended like text().
		if (result.value !== undefined) scriptOutput.push({ type: "text", text: valueText(result.value) });
	}
	const items = formatOutput(scriptOutput);
	items.push(...hoisted);
	if (!result.ok) items.push({ type: "text", text: `Script error:\n${formatError(result, calls)}` });
	if (generatedImages > 0 && !items.some((item) => item.type === "image")) {
		items.push({
			type: "text",
			text: `Note: models.generateImages() returned ${generatedImages} image${generatedImages === 1 ? "" : "s"} that the script did not show. Show each image block of result.output with image(block).`,
		});
	}

	const truncated = await truncateOutput(
		joinAdjacentText(items),
		sourceOptions.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
	);
	// After truncation, which joins the text items and moves images after them, so each path stays
	// next to its image and is never cut.
	const output = joinAdjacentText(await saveImages(truncated.items));
	const wallTime = ((performance.now() - startedAt) / 1000).toFixed(1);
	const header = `${result.ok ? "Script completed" : "Script failed"}\nWall time ${wallTime} seconds\nOutput:\n`;
	const details = snapshot();
	if (truncated.fullOutputPath) details.fullOutputPath = truncated.fullOutputPath;
	return {
		content: [{ type: "text", text: header }, ...output],
		details,
		...(modelUsage ? { usage: modelUsage } : {}),
		...(result.ok ? {} : { isError: true }),
	};
}
