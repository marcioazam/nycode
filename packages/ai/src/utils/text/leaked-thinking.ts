const HARMONY_CONTROL_TOKEN_PATTERN = /<\|(channel|start|end|message|call|return|constrain)\|>/g;
// `[^<>]*`: with `[^>]*` a run of "<|DSML|" with no ">" rescans to the end from every opener (quadratic).
const DSML_TAG_PATTERN = /<(?:｜|\|)DSML(?:｜|\|)[^<>]*>/g;
// Global and stateful: set `lastIndex` before each `exec`.
const THINK_OPEN_PATTERN = /<think>/gi;
const THINK_CLOSE_PATTERN = /<\/think>/gi;

interface Segment {
	fenced: boolean;
	text: string;
}

/** Split markdown text into fenced code segments (` ``` ` or `~~~`) and unfenced prose segments. */
function splitByCodeFences(text: string): Segment[] {
	const lines = text.split("\n");
	const segments: Segment[] = [];
	let currentLines: string[] = [];
	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;

	const flush = (fenced: boolean) => {
		if (currentLines.length === 0) return;
		segments.push({ fenced, text: currentLines.join("\n") });
		currentLines = [];
	};

	for (const line of lines) {
		const trimmed = line.trimStart();
		const fence = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
		if (!inFence && fence !== undefined) {
			flush(false);
			inFence = true;
			fenceChar = fence.charAt(0);
			fenceLen = fence.length;
			currentLines.push(line);
		} else if (
			inFence &&
			fence !== undefined &&
			fence.charAt(0) === fenceChar &&
			fence.length >= fenceLen &&
			trimmed.slice(fence.length).trim() === ""
		) {
			currentLines.push(line);
			flush(true);
			inFence = false;
			fenceChar = "";
			fenceLen = 0;
		} else {
			currentLines.push(line);
		}
	}
	flush(inFence);
	return segments;
}

/**
 * Remove each `<think>...</think>` pair from `text`, pushing its trimmed non-empty content to `thinking`.
 * An opener with no closer is left in the text. One forward scan: a lazy `<think>[\s\S]*?</think>` regex rescans the
 * rest of the text from every opener that has no closer (quadratic).
 */
function extractThinkBlocks(text: string, thinking: string[]): string {
	let visible = "";
	let cursor = 0;
	for (;;) {
		THINK_OPEN_PATTERN.lastIndex = cursor;
		const open = THINK_OPEN_PATTERN.exec(text);
		if (!open) break;
		const innerStart = open.index + open[0].length;
		THINK_CLOSE_PATTERN.lastIndex = innerStart;
		const close = THINK_CLOSE_PATTERN.exec(text);
		if (!close) break;
		visible += text.slice(cursor, open.index);
		const inner = text.slice(innerStart, close.index).trim();
		if (inner.length > 0) thinking.push(inner);
		cursor = close.index + close[0].length;
	}
	return visible + text.slice(cursor);
}

export interface HealedReasoningResult {
	visibleText: string;
	extractedThinking: string[];
}

/**
 * Strip DeepSeek `<｜DSML｜...>` markup and extract `<think>...</think>` blocks leaked into
 * visible assistant text by open-weight / OpenAI-compatible gateways, while leaving any
 * literal examples inside fenced Markdown code blocks completely untouched.
 */
export function healLeakedReasoningText(text: string): HealedReasoningResult {
	if (!/<think>|DSML/i.test(text)) {
		return { visibleText: text, extractedThinking: [] };
	}
	const extractedThinking: string[] = [];
	const segments = splitByCodeFences(text);
	const healedSegments = segments.map((segment) => {
		if (segment.fenced) return segment.text;
		return extractThinkBlocks(segment.text.replace(DSML_TAG_PATTERN, ""), extractedThinking);
	});
	return {
		visibleText: healedSegments.join("\n").replace(/^\n+/, ""),
		extractedThinking,
	};
}

/**
 * Escape reserved Harmony control tokens (`<|channel|>`, `<|start|>`, `<|end|>`, ...) in user
 * or tool inputs so literal tokens in source files do not break template parsing on open-weight servers.
 */
export function escapeHarmonyControlTokens(text: string): string {
	if (!text.includes("<|")) return text;
	return text.replace(HARMONY_CONTROL_TOKEN_PATTERN, "<\u200b|$1|\u200b>");
}
