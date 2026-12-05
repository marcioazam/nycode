// Size limits of the stdio JSONL protocols. Outbound: an optional cap on one RPC event frame (audit finding 21);
// a client opts in with `set_frame_limit`, without it frames are unbounded as in RPC v1. Inbound: a fixed ceiling
// on one command line that the servers (RPC, ACP) enforce.

/**
 * Longest command line a server reads from stdin, in UTF-16 code units. Generous (a prompt with several large
 * base64 images fits) yet far below the engine's string limit, so a peer that never sends a line feed cannot
 * exhaust memory.
 */
export const MAX_INPUT_LINE_CHARS = 128 * 1024 * 1024;

/** Smallest accepted cap: below this even a bare event with a marker may not fit. */
export const MIN_FRAME_LIMIT_BYTES = 16 * 1024;
/** Characters kept at the start of a shrunk string. */
const KEEP_CHARS = 2048;
const MAX_PASSES = 6;

/**
 * `event` serialized as one JSONL line of at most `maxBytes` bytes (newline included): the largest
 * strings are cut to their first {@link KEEP_CHARS} characters plus a marker, biggest first, until
 * the line fits. Large base64 image data is cut the same way, so `truncatedFrame: true` tells the
 * client the event is partial and the full value must come from `get_messages`.
 */
export function serializeLimited(event: object, maxBytes: number): string {
	let line = `${JSON.stringify(event)}\n`;
	if (Buffer.byteLength(line) <= maxBytes) return line;
	let value: unknown = event;
	for (let pass = 0; pass < MAX_PASSES; pass++) {
		const threshold = Math.max(KEEP_CHARS * 2, Math.floor(largestString(value) / 2));
		value = shrink(value, threshold);
		line = `${JSON.stringify({ ...(value as object), truncatedFrame: true })}\n`;
		if (Buffer.byteLength(line) <= maxBytes) return line;
	}
	// Still too big (a huge array of small strings): send a stub the client can act on.
	const type = (event as { type?: unknown }).type;
	return `${JSON.stringify({ type, truncatedFrame: true, error: `event larger than ${maxBytes} bytes` })}\n`;
}

function shrink(value: unknown, threshold: number): unknown {
	if (typeof value === "string") {
		return value.length > threshold
			? `${value.slice(0, KEEP_CHARS)}…[truncated ${value.length - KEEP_CHARS} chars]`
			: value;
	}
	if (Array.isArray(value)) return value.map((item) => shrink(item, threshold));
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shrink(child, threshold)]));
}

function largestString(value: unknown): number {
	if (typeof value === "string") return value.length;
	if (Array.isArray(value)) return value.reduce((max: number, item) => Math.max(max, largestString(item)), 0);
	if (!value || typeof value !== "object") return 0;
	return Object.values(value).reduce((max: number, child) => Math.max(max, largestString(child)), 0);
}
