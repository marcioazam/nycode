// A `write` that would wipe most of a curated document (experimental.contentGuards): overwriting docs, plans or agent
// instruction files with a fraction of their lines (the "... rest unchanged" mistake) is stopped and the model is
// pointed at `edit`. Only curated files of 40 lines or more count; a result under 40% of the old lines is a shrink.
export const SHRINK_MIN_LINES = 40;
export const SHRINK_MIN_RATIO = 0.4;
const CURATED_NAMES = new Set([
	"AGENTS.md",
	"CLAUDE.md",
	"MEMORY.md",
	"ROADMAP.md",
	"STATE.md",
	"README.md",
	"CHANGELOG.md",
]);

export type ShrinkVerdict = { readonly kind: "ok" } | { readonly kind: "blocked"; readonly reason: string };

/** Whether `file` (relative to the project) is a curated document: under docs/ or plans/, or a known file name. */
export function isCuratedDocument(file: string): boolean {
	const parts = file.split(/[\\/]/).filter(Boolean);
	const base = parts.at(-1) ?? "";
	return CURATED_NAMES.has(base) || (file.endsWith(".md") && (parts.includes("docs") || parts.includes("plans")));
}

const lineCount = (text: string) => (text === "" ? 0 : text.split("\n").length);

/** Blocks a write of `next` over `existing` that keeps less than 40% of a curated document's lines. */
export function shrinkVerdict(file: string, existing: string | undefined, next: string): ShrinkVerdict {
	if (existing === undefined || !isCuratedDocument(file)) return { kind: "ok" };
	const before = lineCount(existing);
	const after = lineCount(next);
	if (before < SHRINK_MIN_LINES || after / before >= SHRINK_MIN_RATIO) return { kind: "ok" };
	return {
		kind: "blocked",
		reason: `This write would cut ${file} from ${before} to ${after} lines (${Math.round((1 - after / before) * 100)}% removed). Use edit to change parts of a curated document instead of rewriting it.`,
	};
}
