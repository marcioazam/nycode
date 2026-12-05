// The compaction archive (experimental.layeredCompaction): before a compaction summarizes messages, their full text
// (tool output uncut, images as a marker) is appended to <session>.archive.ndjson, one block per compaction with its
// sha256. The summary stays short; a stack trace it dropped is found again with compaction_archive instead of rerunning
// the command, and nothing is put back into the conversation, so the cached prefix stays as it is.
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import type { Message } from "@nycode/ai";

export interface ArchivedMessage {
	role: "user" | "assistant" | "toolResult";
	toolName?: string;
	text: string;
}

export interface ArchiveRecord {
	foldId: string;
	at: number;
	tokensBefore: number;
	sha256: string;
	messages: ArchivedMessage[];
}

/**
 * What became of a compaction's archive write, told to the model next to the summary so a recovery never assumes an
 * archive that is not there: written (`confirmed`), refused before writing (`failed`), interrupted mid-write so the
 * block may be partial (`unknown`), or not attempted because the session is not saved (`unavailable`).
 */
export type ArchiveOutcome =
	| { kind: "confirmed"; foldId: string }
	| { kind: "failed"; reason: string }
	| { kind: "unknown"; reason: string }
	| { kind: "unavailable"; reason: string };

export interface ArchiveHit {
	foldId: string;
	index: number;
	role: ArchivedMessage["role"];
	snippet: string;
}

/** The archive file beside a session file. */
export function archivePath(sessionFile: string): string {
	return `${sessionFile.replace(/\.jsonl$/, "")}.archive.ndjson`;
}

/** Appends one block; returns its id. The file is created 0600 and never followed through a symlink. */
export function appendArchive(
	file: string,
	messages: readonly Message[],
	tokensBefore: number,
	at = Date.now(),
): string {
	const outcome = recordArchive(file, messages, tokensBefore, at);
	if (outcome.kind !== "confirmed") throw new Error(outcome.reason);
	return outcome.foldId;
}

const SAFE_FOLD_ID = /^[a-zA-Z0-9_-]+$/;

function writeAllSync(fd: number, data: Buffer): void {
	let offset = 0;
	while (offset < data.byteLength) {
		const written = fs.writeSync(fd, data, offset, data.byteLength - offset);
		if (written <= 0) throw new Error("short write to compaction archive");
		offset += written;
	}
}

function sliceCodePointRange(text: string, start: number, end: number): string {
	let s = Math.max(0, start);
	let e = Math.min(text.length, end);
	if (s > 0 && s < text.length) {
		const code = text.charCodeAt(s);
		if (code >= 0xdc00 && code <= 0xdfff) s++;
	}
	if (e > s && e < text.length) {
		const prev = text.charCodeAt(e - 1);
		if (prev >= 0xd800 && prev <= 0xdbff) e--;
	}
	return text.slice(s, e);
}

/** Appends one block and says what happened, without throwing: the caller reports the outcome instead. */
export function recordArchive(
	file: string | undefined,
	messages: readonly Message[],
	tokensBefore: number,
	at = Date.now(),
): ArchiveOutcome {
	if (!file) return { kind: "unavailable", reason: "the session is not saved to a file" };
	const archived = messages.flatMap(archiveMessage);
	const foldId = `b${at.toString(36)}-${randomUUID().slice(0, 6)}`;
	const sha256 = createHash("sha256").update(JSON.stringify(archived)).digest("hex");
	const line = `${JSON.stringify({ foldId, at, tokensBefore, sha256, messages: archived } satisfies ArchiveRecord)}\n`;
	const buf = Buffer.from(line, "utf8");
	const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW;
	let fd: number;
	try {
		fd = fs.openSync(file, flags, 0o600);
	} catch (error) {
		return { kind: "failed", reason: errorText(error) };
	}
	try {
		writeAllSync(fd, buf);
		return { kind: "confirmed", foldId };
	} catch (error) {
		// Part of the line may be on disk; readArchive skips a block whose checksum does not match.
		return { kind: "unknown", reason: errorText(error) };
	} finally {
		fs.closeSync(fd);
	}
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The line appended to a compaction summary so the model knows whether the originals can be recovered. */
export function archiveNote(outcome: ArchiveOutcome): string {
	switch (outcome.kind) {
		case "confirmed":
			return `Compaction archive: confirmed (block ${outcome.foldId}); the summarized messages can be searched with the compaction_archive tool.`;
		case "failed":
			return `Compaction archive: failed (${outcome.reason}); the summarized messages are only in this summary.`;
		case "unknown":
			return `Compaction archive: unknown (${outcome.reason}); the block may be incomplete, so rely on this summary first.`;
		case "unavailable":
			return `Compaction archive: unavailable (${outcome.reason}); the summarized messages are only in this summary.`;
	}
}

function archiveMessage(message: Message): ArchivedMessage[] {
	if (message.role === "user") {
		const text = typeof message.content === "string" ? message.content : blocksText(message.content);
		return text ? [{ role: "user", text }] : [];
	}
	if (message.role === "assistant") {
		const parts = message.content.flatMap((block) =>
			block.type === "text"
				? [block.text]
				: block.type === "toolCall"
					? [`${block.name}(${JSON.stringify(block.arguments)})`]
					: [],
		);
		return parts.length ? [{ role: "assistant", text: parts.join("\n") }] : [];
	}
	if (message.role !== "toolResult") return []; // system messages are rebuilt every turn, not history
	const text = blocksText(message.content);
	return text ? [{ role: "toolResult", toolName: message.toolName, text }] : [];
}

const blocksText = (blocks: readonly { type: string; text?: string }[]): string =>
	blocks.map((block) => (block.type === "text" ? (block.text ?? "") : `[${block.type}]`)).join("\n");

/** The archive's intact blocks: a line that does not parse, has an invalid foldId, or fails sha256 is skipped. */
export function readArchive(file: string): ArchiveRecord[] {
	let text: string;
	try {
		if (fs.lstatSync(file).isSymbolicLink()) return [];
		text = fs.readFileSync(file, "utf8");
	} catch {
		return [];
	}
	return text.split("\n").flatMap((line) => {
		if (!line) return [];
		try {
			const record = JSON.parse(line) as Partial<ArchiveRecord>;
			if (
				typeof record.foldId !== "string" ||
				!SAFE_FOLD_ID.test(record.foldId) ||
				!Array.isArray(record.messages)
			) {
				return [];
			}
			const sum = createHash("sha256").update(JSON.stringify(record.messages)).digest("hex");
			return sum === record.sha256 ? [record as ArchiveRecord] : [];
		} catch {
			return [];
		}
	});
}

/** Messages containing every word of `query` (case-insensitive), newest block first, with a snippet at the match. */
export function searchArchive(records: readonly ArchiveRecord[], query: string, limit = 10): ArchiveHit[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const [firstWord] = words;
	if (!firstWord) return [];
	const hits: ArchiveHit[] = [];
	for (const record of [...records].reverse()) {
		record.messages.forEach((message, index) => {
			const lower = message.text.toLowerCase();
			if (hits.length >= limit || !words.every((word) => lower.includes(word))) return;
			const at = lower.indexOf(firstWord);
			const snippet = sliceCodePointRange(message.text, at - 120, at + 280).replace(/\s+/g, " ");
			hits.push({ foldId: record.foldId, index, role: message.role, snippet });
		});
	}
	return hits;
}

/** Writes one block as readable text to a 0600 file under `dir` (without following symlinks) and returns its path. */
export function materializeBlock(record: ArchiveRecord, dir: string): string {
	if (!SAFE_FOLD_ID.test(record.foldId)) {
		throw new Error(`Invalid archive foldId: ${record.foldId}`);
	}
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const resolvedDir = path.resolve(dir);
	const file = path.resolve(resolvedDir, `${record.foldId}.md`);
	if (path.dirname(file) !== resolvedDir) {
		throw new Error(`Invalid archive foldId: ${record.foldId}`);
	}
	const body = record.messages
		.map((m, i) => `## ${i} ${m.role}${m.toolName ? ` (${m.toolName})` : ""}\n\n${m.text}`)
		.join("\n\n");
	const content = `# Archived block ${record.foldId} (${new Date(record.at).toISOString()})\n\n${body}\n`;
	const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW;
	const fd = fs.openSync(file, flags, 0o600);
	try {
		writeAllSync(fd, Buffer.from(content, "utf8"));
	} finally {
		fs.closeSync(fd);
	}
	return file;
}
