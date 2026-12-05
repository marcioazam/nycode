import type { AgentMessage } from "@nycode/agent-core";
import type { Message, TextContent } from "@nycode/ai";
import { createReadStream, type Stats } from "fs";
import { stat } from "fs/promises";
import { createInterface } from "readline";
import { sleep } from "../../../async/sleep.ts";
import type { PrRef } from "../../worktree/pr-ref.ts";
import { parseSessionEntryLine } from "../entries/entry-parsing.ts";
import type { SessionHeader, SessionInfo, SessionMessageEntry } from "../entries/entry-types.ts";

const MAX_SESSION_INFO_ALL_MESSAGES_BYTES = 32_768;
const FD_RETRY_DELAYS_MS = [50, 150, 400] as const;

function isFdExhaustionError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const code = (error as { code?: unknown }).code;
	return code === "EMFILE" || code === "ENFILE";
}

export async function withFdRetry<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		signal?.throwIfAborted();
		try {
			return await operation();
		} catch (error) {
			const delayMs = FD_RETRY_DELAYS_MS[attempt];
			if (!isFdExhaustionError(error) || delayMs === undefined) {
				throw error;
			}
			await sleep(delayMs, signal);
		}
	}
}

function sliceUtf8Bytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= maxBytes) return text;
	let end = maxBytes;
	// Step back over UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte character.
	while (end > 0 && (buf.readUInt8(end) & 0xc0) === 0x80) {
		end--;
	}
	return buf.subarray(0, end).toString("utf8");
}

function isMessageWithContent(message: AgentMessage): message is Message {
	// A hand-edited or damaged line can carry a null message: it is skipped, not allowed to drop the whole session.
	return (
		typeof message === "object" &&
		message !== null &&
		typeof (message as Message).role === "string" &&
		"content" in message
	);
}

function extractTextContent(message: Message): string {
	const content = message.content;
	if (typeof content === "string") {
		return content;
	}
	return content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join(" ");
}

function getMessageActivityTime(entry: SessionMessageEntry): number | undefined {
	const message = entry.message;
	if (!isMessageWithContent(message)) return undefined;
	if (message.role !== "user" && message.role !== "assistant") return undefined;

	const msgTimestamp = (message as { timestamp?: number }).timestamp;
	if (typeof msgTimestamp === "number") {
		return msgTimestamp;
	}

	const t = new Date(entry.timestamp).getTime();
	return Number.isNaN(t) ? undefined : t;
}

export async function buildSessionInfo(
	filePath: string,
	signal?: AbortSignal,
	fileStats?: Stats,
): Promise<SessionInfo | null> {
	try {
		return await withFdRetry(async () => {
			const stats = fileStats ?? (await stat(filePath));
			let header: SessionHeader | null = null;
			let messageCount = 0;
			let firstMessage = "";
			const allMessages: string[] = [];
			let allMessagesBytes = 0;
			let name: string | undefined;
			let prRef: PrRef | undefined;
			let lastActivityTime: number | undefined;

			// No signal for the stream: leaving the loop early stops readline from listening for the stream's
			// errors, so a later abort would destroy it with an 'error' no listener handles (#11956). The loop
			// checks the signal instead, and the stream is destroyed when reading stops, closing its file.
			const stream = createReadStream(filePath, { encoding: "utf8" });
			try {
				const rl = createInterface({ input: stream, crlfDelay: Infinity });
				for await (const line of rl) {
					signal?.throwIfAborted();
					const entry = parseSessionEntryLine(line);
					if (!entry) continue;

					if (!header) {
						if (entry.type !== "session") return null;
						header = entry;
						if (entry.prRef) {
							prRef = entry.prRef;
						}
						continue;
					}

					// Extract session metadata (use latest, including explicit clears)
					if (entry.type === "session_info") {
						if (entry.name !== undefined) {
							name = entry.name.trim() || undefined;
						}
						if (entry.prRef !== undefined) {
							prRef = entry.prRef;
						}
					}

					if (entry.type !== "message") continue;
					messageCount++;

					const activityTime = getMessageActivityTime(entry);
					if (typeof activityTime === "number") {
						lastActivityTime = Math.max(lastActivityTime ?? 0, activityTime);
					}

					const message = entry.message;
					if (!isMessageWithContent(message)) continue;
					if (message.role !== "user" && message.role !== "assistant") continue;

					const textContent = extractTextContent(message);
					if (!textContent) continue;

					if (!firstMessage && message.role === "user") {
						firstMessage = textContent;
					}

					if (allMessagesBytes < MAX_SESSION_INFO_ALL_MESSAGES_BYTES) {
						const sepBytes = allMessages.length > 0 ? 1 : 0;
						const textBytes = Buffer.byteLength(textContent, "utf8");
						if (allMessagesBytes + sepBytes + textBytes <= MAX_SESSION_INFO_ALL_MESSAGES_BYTES) {
							allMessages.push(textContent);
							allMessagesBytes += sepBytes + textBytes;
						} else {
							const remaining = MAX_SESSION_INFO_ALL_MESSAGES_BYTES - allMessagesBytes - sepBytes;
							if (remaining > 0) {
								const truncated = sliceUtf8Bytes(textContent, remaining);
								if (truncated) {
									allMessages.push(truncated);
								}
							}
							allMessagesBytes = MAX_SESSION_INFO_ALL_MESSAGES_BYTES;
						}
					}
				}
			} finally {
				stream.destroy();
			}
			// An abort while readline waited for the end of the file, after the last line.
			signal?.throwIfAborted();

			if (!header) return null;

			const cwd = typeof header.cwd === "string" ? header.cwd : "";
			const parentSessionPath = header.parentSession;
			const headerTime = typeof header.timestamp === "string" ? new Date(header.timestamp).getTime() : NaN;
			const modified =
				typeof lastActivityTime === "number" && lastActivityTime > 0
					? new Date(lastActivityTime)
					: !Number.isNaN(headerTime)
						? new Date(headerTime)
						: stats.mtime;

			return {
				path: filePath,
				id: header.id,
				cwd,
				...(name !== undefined ? { name } : {}),
				...(prRef ? { prRef } : {}),
				...(parentSessionPath !== undefined ? { parentSessionPath } : {}),
				created: new Date(header.timestamp),
				modified,
				messageCount,
				firstMessage: firstMessage || "(no messages)",
				allMessagesText: allMessages.join(" "),
			};
		}, signal);
	} catch {
		signal?.throwIfAborted();
		return null;
	}
}
