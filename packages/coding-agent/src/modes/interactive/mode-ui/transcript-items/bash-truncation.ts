import type { TruncationResult } from "../../../../core/tools/truncate.ts";

/**
 * The truncation marker of a bash block. `BashExecutionComponent` reads only `truncated`: the executor reports a flag,
 * not the limits it hit, so the counts describe the output as shown.
 */
export function truncatedBashOutput(output: string): TruncationResult {
	const lines = output.split("\n").length;
	const bytes = Buffer.byteLength(output);
	return {
		content: output,
		truncated: true,
		truncatedBy: null,
		totalLines: lines,
		totalBytes: bytes,
		outputLines: lines,
		outputBytes: bytes,
		lastLinePartial: false,
		firstLineExceedsLimit: false,
		maxLines: lines,
		maxBytes: bytes,
	};
}
