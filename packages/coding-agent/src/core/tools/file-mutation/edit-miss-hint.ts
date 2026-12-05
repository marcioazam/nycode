// A short hint for an `edit` whose oldText was not found, so the next attempt can succeed without re-reading the
// file (experimental.editMissHint): the edit may already be applied, or the lines closest to oldText.

const HINT_LINES = 12;
const HINT_LINE_LENGTH = 200;
/** Shorter replacements are too likely to occur in the file by chance to prove the edit was applied. */
const MIN_APPLIED_LENGTH = 20;

const ALREADY_APPLIED = "newText is already in the file, so this edit may already be applied.";

const squash = (text: string): string => text.replace(/\s+/g, "");

/**
 * The hint to append to a "could not find" error, or undefined when there is nothing trustworthy to say.
 * Either newText is already in the file (compared ignoring all whitespace), or the lines of oldText vote, ignoring
 * whitespace, for the line where it most likely starts; at least half of its non-blank lines must agree on one
 * start, and a tie between starts gives no hint, because a wrong hint would steer the model to a wrong edit.
 */
export function missHint(content: string, oldText: string, newText: string): string | undefined {
	const fileLines = content.replace(/\r\n?/g, "\n").split("\n");
	const squashedNew = squash(newText);
	if (squashedNew.length >= MIN_APPLIED_LENGTH && squash(fileLines.join("\n")).includes(squashedNew)) {
		return ALREADY_APPLIED;
	}

	const oldLines = oldText.replace(/\r\n?/g, "\n").split("\n");
	const linesByKey = new Map<string, number[]>();
	fileLines.forEach((line, index) => {
		const key = squash(line);
		if (key) linesByKey.set(key, [...(linesByKey.get(key) ?? []), index]);
	});

	const votes = new Map<number, number>();
	let voters = 0;
	oldLines.forEach((line, offset) => {
		const key = squash(line);
		if (!key) return;
		voters++;
		for (const index of linesByKey.get(key) ?? []) {
			if (index >= offset) votes.set(index - offset, (votes.get(index - offset) ?? 0) + 1);
		}
	});

	const ranked = [...votes].sort((a, b) => b[1] - a[1]);
	const [start, count] = ranked[0] ?? [0, 0];
	if (count === 0 || count * 2 < voters || ranked[1]?.[1] === count) return undefined;

	const shown = fileLines.slice(start, start + Math.min(oldLines.length, HINT_LINES));
	const width = String(start + shown.length).length;
	const numbered = shown.map(
		(line, i) => `${String(start + i + 1).padStart(width, " ")}\t${line.slice(0, HINT_LINE_LENGTH)}`,
	);
	return `The closest lines in the file:\n${numbered.join("\n")}`;
}
