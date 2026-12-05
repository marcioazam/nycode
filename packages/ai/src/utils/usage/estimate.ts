import type { ImageContent, Message, TextContent, Usage } from "../../types/messages.ts";
import type { TranscriptContext } from "../../types/tools-and-context.ts";
import { getSystemMessageText } from "../text/text.ts";

export interface ContextUsageEstimate {
	/** Estimated total context tokens. */
	tokens: number;
	/** Tokens reported by the most recent applicable assistant usage block. */
	usageTokens: number;
	/** Estimated tokens after the most recent applicable assistant usage block. */
	trailingTokens: number;
	/** Index of the applicable message that provided usage, or null when none exists. */
	lastUsageIndex: number | null;
}

export const DEFAULT_CHARS_PER_TOKEN = 3.5;
const CHARS_PER_TOKEN = DEFAULT_CHARS_PER_TOKEN;
const ESTIMATED_IMAGE_CHARS = 4800;

export interface TokenEstimateOptions {
	charsPerToken?: number;
	imageTokens?: (image: ImageContent) => number;
}

const DEEPSEEK_PATCH_SIZE = 14;
const DEEPSEEK_DOWNSAMPLE_RATIO = 3;
const DEEPSEEK_MAX_IMAGE_TOKENS = 1024;
const DEEPSEEK_MIN_PIXELS = 544 * 544;
const DEEPSEEK_CELL_SIZE = DEEPSEEK_PATCH_SIZE * DEEPSEEK_DOWNSAMPLE_RATIO;

interface DeepSeekGridResize {
	readonly gridHeight: number;
	readonly gridWidth: number;
	readonly bestHeight: number;
	readonly bestWidth: number;
	readonly numTokens: number;
}

function intDiv(value: number, divisor: number): number {
	return Math.floor(value / divisor);
}

function ceilDiv(value: number, divisor: number): number {
	return Math.floor((value + divisor - 1) / divisor);
}

function deepSeekGridTokens(gridHeight: number, gridWidth: number): number {
	return gridHeight * (gridWidth + 1) + 2;
}

function deepSeekGridCells(paddedLength: number): number {
	return ceilDiv(intDiv(paddedLength, DEEPSEEK_PATCH_SIZE), DEEPSEEK_DOWNSAMPLE_RATIO);
}

function solveDeepSeekResizeRatio(height: number, width: number, budget: number): DeepSeekGridResize {
	const aspect = height / width;
	const idealGridWidth = Math.sqrt((budget - 2) / aspect + 0.25) - 0.5;
	const idealGridHeight = idealGridWidth * aspect;
	let bestHeight: number;
	let bestWidth: number;
	if (idealGridWidth < 1) {
		const solvedGridWidth = 1;
		const solvedGridHeight = intDiv(budget - 2, solvedGridWidth + 1);
		bestWidth = solvedGridWidth * DEEPSEEK_CELL_SIZE;
		bestHeight = solvedGridHeight * DEEPSEEK_CELL_SIZE;
	} else if (idealGridHeight < 1) {
		const solvedGridHeight = 1;
		const solvedGridWidth = intDiv(budget - 2, solvedGridHeight) - 1;
		bestWidth = solvedGridWidth * DEEPSEEK_CELL_SIZE;
		bestHeight = solvedGridHeight * DEEPSEEK_CELL_SIZE;
	} else {
		const solvedGridWidth = Math.trunc(idealGridWidth);
		const solvedGridHeight = Math.trunc(idealGridHeight);
		const scale = Math.min(
			(solvedGridWidth * DEEPSEEK_CELL_SIZE) / width,
			(solvedGridHeight * DEEPSEEK_CELL_SIZE) / height,
		);
		bestWidth = Math.trunc((width * scale) / DEEPSEEK_PATCH_SIZE) * DEEPSEEK_PATCH_SIZE;
		bestHeight = Math.trunc((height * scale) / DEEPSEEK_PATCH_SIZE) * DEEPSEEK_PATCH_SIZE;
	}
	const gridHeight = deepSeekGridCells(bestHeight);
	const gridWidth = deepSeekGridCells(bestWidth);
	return { gridHeight, gridWidth, bestHeight, bestWidth, numTokens: deepSeekGridTokens(gridHeight, gridWidth) };
}

function deepSeekResizeOnce(width: number, height: number): DeepSeekGridResize {
	let scaledWidth = width;
	let scaledHeight = height;
	const pixels = scaledWidth * scaledHeight;
	if (pixels < DEEPSEEK_MIN_PIXELS && pixels > 0) {
		const scale = Math.sqrt(DEEPSEEK_MIN_PIXELS / pixels);
		scaledWidth = Math.trunc(scaledWidth * scale);
		scaledHeight = Math.trunc(scaledHeight * scale);
	}
	const paddedWidth = ceilDiv(scaledWidth, DEEPSEEK_PATCH_SIZE) * DEEPSEEK_PATCH_SIZE;
	const paddedHeight = ceilDiv(scaledHeight, DEEPSEEK_PATCH_SIZE) * DEEPSEEK_PATCH_SIZE;
	const gridHeight = deepSeekGridCells(paddedHeight);
	const gridWidth = deepSeekGridCells(paddedWidth);
	const direct: DeepSeekGridResize = {
		gridHeight,
		gridWidth,
		bestHeight: paddedHeight,
		bestWidth: paddedWidth,
		numTokens: deepSeekGridTokens(gridHeight, gridWidth),
	};
	if (direct.numTokens <= DEEPSEEK_MAX_IMAGE_TOKENS) return direct;
	return solveDeepSeekResizeRatio(scaledHeight, scaledWidth, DEEPSEEK_MAX_IMAGE_TOKENS);
}

/**
 * Compute optimal request image dimensions for DeepSeek V4.1 vision models (14px patch grid, 3:1
 * downsample, <= 1024 tokens). Small images are never enlarged.
 */
export function deepSeekRequestImageDimensions(width: number, height: number): { width: number; height: number } {
	if (width <= 0 || height <= 0) return { width: Math.max(1, width), height: Math.max(1, height) };
	const paddedWidth = ceilDiv(width, DEEPSEEK_PATCH_SIZE) * DEEPSEEK_PATCH_SIZE;
	const paddedHeight = ceilDiv(height, DEEPSEEK_PATCH_SIZE) * DEEPSEEK_PATCH_SIZE;
	if (
		deepSeekGridTokens(deepSeekGridCells(paddedHeight), deepSeekGridCells(paddedWidth)) <= DEEPSEEK_MAX_IMAGE_TOKENS
	) {
		return { width, height };
	}
	const solved = solveDeepSeekResizeRatio(height, width, DEEPSEEK_MAX_IMAGE_TOKENS);
	const longEdge = width >= height ? solved.bestWidth : solved.bestHeight;
	if (longEdge >= Math.max(width, height)) return { width, height };
	return width >= height
		? { width: longEdge, height: Math.max(1, Math.round((longEdge * height) / width)) }
		: { width: Math.max(1, Math.round((longEdge * width) / height)), height: longEdge };
}

/**
 * Exact DeepSeek V4.1 vision token count for an image of `width x height` pixels (capped at 1024).
 */
export function deepSeekImageTokens(width: number, height: number): number {
	if (width <= 0 || height <= 0) return 0;
	let result = deepSeekResizeOnce(width, height);
	for (let iteration = 1; iteration < 10; iteration += 1) {
		const next = deepSeekResizeOnce(result.bestWidth, result.bestHeight);
		if (
			next.gridHeight === result.gridHeight &&
			next.gridWidth === result.gridWidth &&
			next.bestHeight === result.bestHeight &&
			next.bestWidth === result.bestWidth &&
			next.numTokens === result.numTokens
		) {
			return result.numTokens;
		}
		result = next;
	}
	return result.numTokens;
}

export function calculateContextTokens(usage: Usage): number {
	return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function safeJsonStringify(value: unknown): string {
	try {
		return JSON.stringify(value) ?? "undefined";
	} catch {
		return "[unserializable]";
	}
}

interface TextUnits {
	/** UTF-16 units below U+0800 (ASCII, accented Latin, Greek, Cyrillic), estimated at `charsPerToken`. */
	ascii: number;
	/** Code points from U+0800 (CJK, Indic, symbols, astral), estimated at one token each. */
	wide: number;
}

function countUnits(text: string, into: TextUnits): void {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x800) {
			into.ascii++;
			continue;
		}
		into.wide++;
		// Skip the low half of a surrogate pair so an astral code point counts once.
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) i++;
		}
	}
}

function unitsToTokens(units: TextUnits, divisor: number): number {
	return Math.ceil(units.ascii / divisor) + units.wide;
}

export function estimateTextTokens(text: string, charsPerToken = CHARS_PER_TOKEN): number {
	const divisor = charsPerToken > 0 ? charsPerToken : CHARS_PER_TOKEN;
	const units: TextUnits = { ascii: 0, wide: 0 };
	countUnits(text, units);
	return unitsToTokens(units, divisor);
}

export function estimateTextAndImageContentTokens(
	content: string | Array<TextContent | ImageContent>,
	options?: TokenEstimateOptions,
): number {
	const divisor = options?.charsPerToken && options.charsPerToken > 0 ? options.charsPerToken : CHARS_PER_TOKEN;
	if (typeof content === "string") return estimateTextTokens(content, divisor);
	const units: TextUnits = { ascii: 0, wide: 0 };
	let explicitImageTokens = 0;
	for (const block of content) {
		if (block.type === "text") {
			countUnits(block.text, units);
		} else if (options?.imageTokens) {
			explicitImageTokens += options.imageTokens(block);
		} else {
			units.ascii += ESTIMATED_IMAGE_CHARS;
		}
	}
	return unitsToTokens(units, divisor) + explicitImageTokens;
}

// Messages in a request are not mutated once complete, so the default-options estimate is stable per object.
const messageTokenCache = new WeakMap<object, number>();

export function estimateMessageTokens(message: Message, options?: TokenEstimateOptions): number {
	if (options) return computeMessageTokens(message, options);
	const cached = messageTokenCache.get(message);
	if (cached !== undefined) return cached;
	const tokens = computeMessageTokens(message, undefined);
	messageTokenCache.set(message, tokens);
	return tokens;
}

function computeMessageTokens(message: Message, options: TokenEstimateOptions | undefined): number {
	const divisor = options?.charsPerToken && options.charsPerToken > 0 ? options.charsPerToken : CHARS_PER_TOKEN;

	if (message.role === "system") {
		return (
			estimateTextTokens(getSystemMessageText(message), divisor) +
			estimateToolsTokens(message.toolsAdded, divisor) +
			estimateToolsTokens(message.toolsRemoved, divisor)
		);
	}
	if (message.role === "user") return estimateTextAndImageContentTokens(message.content, options);
	if (message.role === "toolResult") return estimateTextAndImageContentTokens(message.content, options);

	const units: TextUnits = { ascii: 0, wide: 0 };
	for (const block of message.content) {
		if (block.type === "text") {
			countUnits(block.text, units);
		} else if (block.type === "thinking") {
			countUnits(block.thinking, units);
		} else {
			countUnits(block.name, units);
			countUnits(safeJsonStringify(block.arguments), units);
		}
	}
	return unitsToTokens(units, divisor);
}

function getLastAssistantUsageInfo(messages: readonly Message[]): { usage: Usage; index: number } | undefined {
	let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
	let usageInfo: { usage: Usage; index: number } | undefined;

	for (const [i, message] of messages.entries()) {
		if (message.role === "assistant") {
			// A newer prefix message was inserted after this response (for example, a
			// compaction summary), so its usage cannot describe the current prefix.
			const usageAppliesToPrefix = message.timestamp >= latestPrefixTimestamp;
			if (
				usageAppliesToPrefix &&
				message.stopReason !== "aborted" &&
				message.stopReason !== "error" &&
				calculateContextTokens(message.usage) > 0
			) {
				usageInfo = { usage: message.usage, index: i };
			}
		}
		latestPrefixTimestamp = Math.max(latestPrefixTimestamp, message.timestamp);
	}

	return usageInfo;
}

export function estimateContextTokens(context: TranscriptContext | readonly Message[]): ContextUsageEstimate {
	const messages = "messages" in context ? context.messages : context;
	const usageInfo = getLastAssistantUsageInfo(messages);
	if (usageInfo) {
		const usageTokens = calculateContextTokens(usageInfo.usage);
		let trailingTokens = 0;
		for (const message of messages.slice(usageInfo.index + 1)) {
			trailingTokens += estimateMessageTokens(message);
		}
		return { tokens: usageTokens + trailingTokens, usageTokens, trailingTokens, lastUsageIndex: usageInfo.index };
	}

	let tokens = 0;
	for (const message of messages) tokens += estimateMessageTokens(message);
	return { tokens, usageTokens: 0, trailingTokens: tokens, lastUsageIndex: null };
}

function estimateToolsTokens(tools: readonly unknown[] | undefined, charsPerToken = CHARS_PER_TOKEN): number {
	if (!tools || tools.length === 0) return 0;
	return estimateTextTokens(safeJsonStringify(tools), charsPerToken);
}
