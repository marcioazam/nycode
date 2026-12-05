/**
 * Bash command execution with streaming support and cancellation.
 *
 * This module provides a unified bash execution implementation used by:
 * - AgentSession.executeBash() for interactive and RPC modes
 * - Direct calls from modes that need bash execution
 */

import { createOutputFileStream, type OutputFileStream } from "../../fs/output-files.ts";
import { splitIncompleteAnsiSuffix, stripAnsi } from "../../text/ansi.ts";
import { sanitizeBinaryOutput } from "../../text/sanitize-invisible.ts";
import type { BashOperations } from "../tools/shell/bash.ts";
import { DEFAULT_MAX_SPILL_BYTES } from "../tools/shell/output-accumulator.ts";
import { DEFAULT_MAX_BYTES, truncateTail } from "../tools/truncate.ts";

// ============================================================================
// Types
// ============================================================================

export interface BashExecutorOptions {
	/** Callback for streaming output chunks (already sanitized) */
	onChunk?: (chunk: string) => void;
	/** AbortSignal for cancellation */
	signal?: AbortSignal;
}

export interface BashResult {
	/** Combined stdout + stderr output (sanitized, possibly truncated) */
	output: string;
	/** Process exit code (undefined if killed/cancelled) */
	exitCode: number | undefined;
	/** Whether the command was cancelled via signal */
	cancelled: boolean;
	/** Whether the output was truncated */
	truncated: boolean;
	/** Path to temp file containing full output (if output exceeded truncation threshold and the file could be saved) */
	fullOutputPath?: string;
	/** Why the full output could not be saved to a temp file (if output exceeded truncation threshold) */
	fullOutputError?: string;
}

// ============================================================================
// Implementation
// ============================================================================

/**
 * Execute a bash command using custom BashOperations.
 * Used for remote execution (SSH, containers, etc.).
 */
export async function executeBashWithOperations(
	command: string,
	cwd: string,
	operations: BashOperations,
	options?: BashExecutorOptions,
): Promise<BashResult> {
	const outputChunks: string[] = [];
	let outputBytes = 0;
	let discardedOutput = false;
	const maxOutputBytes = DEFAULT_MAX_BYTES * 2;

	let tempFile: OutputFileStream | undefined;
	let spilledBytes = 0;
	let spillCapped = false;
	let totalBytes = 0;
	// Output after the command ended (from processes it left running) is not part of its result.
	let acceptingOutput = true;

	const writeSpillText = (text: string) => {
		if (!tempFile || tempFile.result.kind !== "saved" || spillCapped || !text) return;
		const bytes = Buffer.byteLength(text, "utf-8");
		const remaining = DEFAULT_MAX_SPILL_BYTES - spilledBytes;
		if (remaining <= 0) {
			spillCapped = true;
			return;
		}
		if (bytes <= remaining) {
			spilledBytes += bytes;
			tempFile.write(text);
			return;
		}
		const buf = Buffer.from(text, "utf-8").subarray(0, remaining);
		spilledBytes += buf.length;
		spillCapped = true;
		tempFile.write(buf);
		tempFile.write(`\n[nycode: disk spill truncated at ${DEFAULT_MAX_SPILL_BYTES} bytes]\n`);
	};

	const ensureTempFile = () => {
		if (tempFile) {
			return;
		}
		tempFile = createOutputFileStream("nycode-bash", ".log");
		for (const chunk of outputChunks) {
			writeSpillText(chunk);
		}
	};

	const decoder = new TextDecoder();
	// Unfinished escape sequence at the end of the previous chunk, completed by the next chunk.
	let pendingAnsi = "";

	const appendText = (rawText: string) => {
		// Sanitize: strip ANSI, replace binary garbage, normalize newlines
		const text = sanitizeBinaryOutput(stripAnsi(rawText)).replace(/\r/g, "");
		if (!text) {
			return;
		}

		// Start writing to temp file if exceeds threshold
		if (totalBytes > DEFAULT_MAX_BYTES) {
			ensureTempFile();
		}

		if (tempFile) {
			writeSpillText(text);
		}

		// Keep rolling buffer
		outputChunks.push(text);
		outputBytes += text.length;
		while (outputBytes > maxOutputBytes && outputChunks.length > 1) {
			const removed = outputChunks.shift();
			if (removed === undefined) break;
			outputBytes -= removed.length;
			discardedOutput = true;
		}

		// Stream to callback
		if (options?.onChunk) {
			options.onChunk(text);
		}
	};

	const onData = (data: Buffer) => {
		if (!acceptingOutput) {
			return;
		}
		totalBytes += data.length;
		const { complete, pending } = splitIncompleteAnsiSuffix(pendingAnsi + decoder.decode(data, { stream: true }));
		pendingAnsi = pending;
		appendText(complete);
	};

	const flushOutput = () => {
		const rest = pendingAnsi + decoder.decode();
		pendingAnsi = "";
		appendText(rest);
	};

	let exitCode: number | null = null;
	try {
		({ exitCode } = await operations.exec(command, cwd, {
			onData,
			...(options?.signal !== undefined ? { signal: options.signal } : {}),
		}));
	} catch (err) {
		// An aborted command still returns the output it produced so far
		if (!options?.signal?.aborted) {
			acceptingOutput = false;
			await tempFile?.close();
			throw err;
		}
	}
	// The result is decided when the command ends: closing the file below takes time, and an abort or
	// output during it must not change the result.
	acceptingOutput = false;
	const cancelled = options?.signal?.aborted ?? false;

	flushOutput();
	const fullOutput = outputChunks.join("");
	const truncationResult = truncateTail(fullOutput);
	if (truncationResult.truncated) {
		ensureTempFile();
	}
	// A failed file is dropped: the result keeps the in-memory tail without a path.
	const saved = await tempFile?.close();
	const truncated = discardedOutput || truncationResult.truncated;

	return {
		output: truncationResult.truncated ? truncationResult.content : fullOutput,
		exitCode: cancelled ? undefined : (exitCode ?? undefined),
		cancelled,
		truncated,
		...(saved?.kind === "saved" ? { fullOutputPath: saved.path } : {}),
		// The file opens on raw bytes, before ANSI codes and carriage returns are stripped, so it can fail
		// for output that turns out not to be truncated; nothing is missing then.
		...(truncated && saved?.kind === "failed" ? { fullOutputError: saved.error } : {}),
	};
}
