// The first prompt: piped stdin, the message arguments and `@file` arguments.

import type { ImageContent } from "@nycode/ai";
import type { Args } from "../args/args.ts";
import { processFileArguments } from "../file-processor.ts";
import { buildInitialMessage, decodeStdinBytes } from "../initial-message.ts";

/**
 * Read all content from piped stdin.
 * Returns undefined if stdin is a TTY (interactive terminal).
 */
export async function readPipedStdin(): Promise<string | undefined> {
	// If stdin is a TTY, we're running interactively - don't read stdin
	if (process.stdin.isTTY) {
		return undefined;
	}

	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		process.stdin.on("data", (chunk: Buffer) => {
			chunks.push(chunk);
		});
		process.stdin.on("end", () => {
			resolve(decodeStdinBytes(Buffer.concat(chunks)).trim() || undefined);
		});
		process.stdin.resume();
	});
}

export async function prepareInitialMessage(
	parsed: Args,
	stdinContent?: string,
): Promise<{
	initialMessage?: string;
	initialImages?: ImageContent[];
}> {
	if (parsed.verbatimPrompts || parsed.fileArgs.length === 0) {
		return buildInitialMessage({ parsed, stdinContent });
	}

	// AgentSession resizes these after extension hooks select the request model.
	const { text, images } = await processFileArguments(parsed.fileArgs, { autoResizeImages: false });
	return buildInitialMessage({
		parsed,
		fileText: text,
		fileImages: images,
		stdinContent,
	});
}
