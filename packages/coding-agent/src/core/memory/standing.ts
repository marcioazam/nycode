// Standing instructions: a short list of permanent directives in the memory store's STANDING.md, written only by the
// user (/memory pin and /memory unpin, or the user's editor through /memory edit) and never by the memory tool, so an
// automation or the model cannot rewrite them. At most 20 entries and 2,000 characters, injected into the prompt.
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";
import { scanBlockMessage, scanUserText } from "./content-scanner.ts";

/** One pinned directive, numbered from 1 as /memory unpin takes it. */
export interface StandingEntry {
	readonly index: number;
	readonly text: string;
}

export const STANDING_FILE = "STANDING.md";
export const STANDING_MAX_ENTRIES = 20;
export const STANDING_MAX_CHARS = 2_000;
const HEADER = "# Standing instructions";

/** The result of a pin or unpin: the new list, or why nothing changed. */
export type StandingChange =
	| { readonly kind: "ok"; readonly entries: readonly StandingEntry[] }
	| { readonly kind: "error"; readonly message: string };

// The last read per file, keyed by mtime and size: the prompt hook reads it every turn.
const cache = new Map<string, { token: string; entries: StandingEntry[] }>();

/** The entries of `dir`'s STANDING.md (none when it is missing), read again only when the file changed. */
export function readStanding(dir: string): StandingEntry[] {
	const file = path.join(dir, STANDING_FILE);
	let token: string;
	try {
		const stat = fs.statSync(file);
		token = `${stat.mtimeMs}:${stat.size}`;
	} catch {
		cache.delete(file);
		return [];
	}
	const hit = cache.get(file);
	if (hit?.token === token) return hit.entries;
	const entries = parseStanding(fs.readFileSync(file, "utf8"));
	cache.set(file, { token, entries });
	return entries;
}

/** The `- item` lines of a STANDING.md, numbered; other lines (the header, notes) are ignored. */
export function parseStanding(text: string): StandingEntry[] {
	return text
		.split("\n")
		.filter((line) => line.startsWith("- "))
		.map((line) => line.slice(2).trim())
		.filter((entryText) => entryText !== "")
		.map((entryText, i) => ({ index: i + 1, text: entryText }));
}

/** Appends a directive, checked for hidden characters and secrets and kept within the caps. */
export function addStanding(dir: string, raw: string): StandingChange {
	const text = raw.replace(/\s+/g, " ").trim();
	if (text === "") return { kind: "error", message: "Usage: /memory pin <instruction>" };
	const blocked = scanBlockMessage(scanUserText(text));
	if (blocked) return { kind: "error", message: blocked.replace("Memory not saved", "Not pinned") };
	const next = [...readStanding(dir).map((e) => e.text), text];
	if (next.length > STANDING_MAX_ENTRIES)
		return { kind: "error", message: `Not pinned: the list is full (${STANDING_MAX_ENTRIES}); unpin one first.` };
	if (next.reduce((n, t) => n + t.length, 0) > STANDING_MAX_CHARS)
		return { kind: "error", message: `Not pinned: the list would pass ${STANDING_MAX_CHARS} characters.` };
	return { kind: "ok", entries: writeStanding(dir, next) };
}

/** Removes directive number `rawIndex` (from 1). */
export function removeStanding(dir: string, rawIndex: string): StandingChange {
	const entries = readStanding(dir);
	const n = Number(rawIndex.trim());
	if (!Number.isInteger(n) || n < 1 || n > entries.length)
		return { kind: "error", message: `Usage: /memory unpin <1-${Math.max(entries.length, 1)}>` };
	return {
		kind: "ok",
		entries: writeStanding(
			dir,
			entries.filter((e) => e.index !== n).map((e) => e.text),
		),
	};
}

function writeStanding(dir: string, texts: string[]): StandingEntry[] {
	fs.mkdirSync(dir, { recursive: true });
	atomicWriteFileSync(path.join(dir, STANDING_FILE), `${[HEADER, "", ...texts.map((t) => `- ${t}`)].join("\n")}\n`);
	return texts.map((text, i) => ({ index: i + 1, text }));
}

/**
 * The prompt section for `entries`, or undefined when there are none. A file edited by hand past the caps is cut to
 * them here, so the prompt never carries more than 20 entries and 2,000 characters.
 */
export function standingPromptText(entries: readonly StandingEntry[]): string | undefined {
	const lines: string[] = [];
	let chars = 0;
	for (const entry of entries.slice(0, STANDING_MAX_ENTRIES)) {
		chars += entry.text.length;
		if (chars > STANDING_MAX_CHARS) break;
		lines.push(`- ${entry.text}`);
	}
	if (lines.length === 0) return undefined;
	return `Standing instructions pinned by the user (only the user changes them):\n\n${lines.join("\n")}`;
}

/** The numbered list for /memory pin, unpin and the listing. */
export function formatStanding(entries: readonly StandingEntry[]): string {
	return entries.length === 0 ? "No standing instructions." : entries.map((e) => `${e.index}. ${e.text}`).join("\n");
}

/** /memory pin <text> and /memory unpin <n>: change the list and show it, or say why nothing changed. */
export function standingCommand(
	verb: "pin" | "unpin",
	rest: string,
	dir: string,
	notify: (message: string, level: "info" | "error") => void,
): void {
	let change: StandingChange;
	try {
		change = verb === "pin" ? addStanding(dir, rest) : removeStanding(dir, rest);
	} catch (error) {
		notify(`Standing instructions not changed: ${error instanceof Error ? error.message : String(error)}`, "error");
		return;
	}
	if (change.kind === "error") notify(change.message, "error");
	else notify(`Standing instructions (${path.join(dir, STANDING_FILE)}):\n${formatStanding(change.entries)}`, "info");
}
