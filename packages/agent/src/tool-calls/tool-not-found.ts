// Error text for a tool call whose name matches no registered tool, with "did you mean" suggestions.

const MAX_SUGGESTIONS = 3;

/** Build the error for an unknown tool name, suggesting up to three close registered names. */
export function formatToolNotFoundMessage(name: string, available: readonly string[]): string {
	const suggestions = suggestToolNames(name, available);
	if (suggestions.length === 0) return `Tool ${name} not found`;
	return `Tool ${name} not found. Did you mean ${suggestions.join(", ")}?`;
}

/** The registered tool an alias names for `name`, or undefined when there is no alias or its target is not registered. */
export function resolveToolAlias(
	name: string,
	available: readonly string[],
	aliases: ReadonlyMap<string, string> | undefined,
): string | undefined {
	const target = aliases?.get(name);
	return target !== undefined && target !== name && available.includes(target) ? target : undefined;
}

/**
 * Rank registered names by closeness: a shared last segment (`mcp__server__foo` vs `foo`) first,
 * then a case-insensitive substring match, then edit distance within a third of the name length.
 */
export function suggestToolNames(name: string, available: readonly string[]): string[] {
	const wanted = name.toLowerCase();
	const wantedTail = lastSegment(wanted);
	const scored: { name: string; score: number }[] = [];
	for (const candidate of available) {
		const lower = candidate.toLowerCase();
		if (lower === wanted) continue;
		let score: number | undefined;
		if (lastSegment(lower) === wantedTail) score = 0;
		else if (lower.includes(wanted) || wanted.includes(lower)) score = 1;
		else {
			const distance = levenshtein(wanted, lower);
			if (distance <= Math.max(2, Math.floor(wanted.length / 3))) score = 2 + distance;
		}
		if (score !== undefined) scored.push({ name: candidate, score });
	}
	scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
	return scored.slice(0, MAX_SUGGESTIONS).map((entry) => entry.name);
}

function lastSegment(name: string): string {
	const parts = name.split(/__|[.:/]/);
	return parts[parts.length - 1] ?? name;
}

function levenshtein(a: string, b: string): number {
	// One row of the edit-distance table at a time: `previous[j]` is the distance from the part of `a` already
	// read to the first `j` characters of `b`.
	let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
	let distance = b.length;
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		let left = i;
		let diagonal = i - 1;
		for (const [j, above] of previous.slice(1).entries()) {
			left = Math.min(above + 1, left + 1, diagonal + (a[i - 1] === b[j] ? 0 : 1));
			current.push(left);
			diagonal = above;
		}
		previous = current;
		distance = left;
	}
	return distance;
}
