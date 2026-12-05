// A short journal of the session's hard facts (experimental.contextIndex): the latest requests, the files edited and
// how often, and errors still unanswered. A compaction summary paraphrases them away; after one, the journal is given
// back once as <context_mode_state>, at most 2 KiB, filled greedily by value per byte with repeats of a section decayed.

import { sliceHead } from "../tools/truncate.ts";

export const STATE_MAX_BYTES = 2048;
const MAX_PROMPTS = 5;
const MAX_ERRORS = 8;
const LINE_MAX = 240;

type Section = "request" | "edited" | "error";
const WEIGHT: Readonly<Record<Section, number>> = { error: 3, request: 2, edited: 1 };

const clip = (text: string) => {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > LINE_MAX ? `${sliceHead(line, LINE_MAX)}…` : line;
};

export class SessionJournal {
	private prompts: string[] = [];
	private edits = new Map<string, number>();
	private errors: string[] = [];

	recordPrompt(text: string): void {
		if (!text.trim()) return;
		this.prompts = [...this.prompts.filter((p) => p !== clip(text)), clip(text)].slice(-MAX_PROMPTS);
	}

	recordEdit(file: string): void {
		this.edits.set(file, (this.edits.get(file) ?? 0) + 1);
	}

	recordError(tool: string, message: string): void {
		const line = clip(`${tool}: ${message.split("\n")[0] ?? ""}`);
		this.errors = [...this.errors.filter((e) => e !== line), line].slice(-MAX_ERRORS);
	}

	/** A later success of the same tool answers its earlier errors. */
	recordSuccess(tool: string): void {
		this.errors = this.errors.filter((e) => !e.startsWith(`${tool}: `));
	}

	/** The state block, or undefined when the journal is empty. */
	snapshot(maxBytes = STATE_MAX_BYTES): string | undefined {
		const candidates: Array<{ section: Section; line: string; recency: number }> = [
			...this.errors.map((line, i) => ({ section: "error" as const, line: `error ${line}`, recency: i })),
			...this.prompts.map((line, i) => ({ section: "request" as const, line: `request: ${line}`, recency: i })),
			...[...this.edits].map(([file, n], i) => ({
				section: "edited" as const,
				line: `edited ${file} (${n}x)`,
				recency: i,
			})),
		];
		if (candidates.length === 0) return undefined;
		const open = "<context_mode_state>";
		const close = "</context_mode_state>";
		let used = Buffer.byteLength(`${open}\n${close}`);
		const taken = new Map<Section, number>();
		const chosen: string[] = [];
		const pool = [...candidates];
		while (pool.length > 0) {
			// value per byte, recent first, each repeat of a section worth 0.7x the one before
			const score = (c: (typeof pool)[number]) =>
				(WEIGHT[c.section] * (1 + c.recency / 10) * 0.7 ** (taken.get(c.section) ?? 0)) / Buffer.byteLength(c.line);
			pool.sort((a, b) => score(b) - score(a));
			const next = pool.shift();
			if (!next) break;
			const size = Buffer.byteLength(next.line) + 1;
			if (used + size > maxBytes) continue;
			used += size;
			chosen.push(next.line);
			taken.set(next.section, (taken.get(next.section) ?? 0) + 1);
		}
		return chosen.length > 0 ? `${open}\n${chosen.join("\n")}\n${close}` : undefined;
	}
}
