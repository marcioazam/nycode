// Condenses verbose output of common dev commands while keeping every failure line (audit finding 9).

import { stripAnsi } from "../../../text/ansi.ts";

/** Output shorter than this is returned as is. */
export const MIN_MINIMIZE_CHARS = 1500;

/** Condensed output and the filter that produced it. */
export type MinimizedOutput = { text: string; filter: string };

type Filter = { name: string; matches: RegExp; drop: RegExp[] };

// Lines that always survive: a filter may only remove noise around them.
const KEEP =
	/error|fail|✗|×|traceback|exception|assert|panic|warning: unused|^\s*at |:\d+:\d+|^E\s|^>\s|^-{3,}|^={3,}|^\s*[+-]{1,3}\s|summary|^\s*tests?:|tests?\s+\d|test result|exit code/i;

const FILTERS: Filter[] = [
	{
		name: "test-runner",
		matches: /\b(vitest|jest|mocha|pytest|py\.test|npm (run )?test|pnpm (run )?test|yarn test|bun test|go test)\b/,
		drop: [
			/^\s*(✓|√|✔)\s/,
			/\bPASSED\b/,
			/^\s*ok\s+\d+\s/,
			/^ok\s+\S+\s+[\d.]+s$/,
			/^\s*PASS\s/,
			/^=== RUN\s/,
			/^--- PASS:/,
			/^\s*$/,
		],
	},
	{
		name: "cargo",
		matches: /\bcargo\s+(build|test|check|clippy|run)\b/,
		drop: [
			/^\s*(Compiling|Checking|Downloaded|Downloading|Fresh|Blocking|Locking|Updating|Adding)\s/,
			/^test .* \.\.\. ok$/,
			/^\s*$/,
		],
	},
	{
		name: "package-install",
		matches: /\b(npm|pnpm|yarn|bun)\s+(install|i|ci|add)\b|\bpip3?\s+install\b/,
		drop: [
			/^npm (WARN|notice)\b/,
			/^\s*(Collecting|Downloading|Using cached|Requirement already satisfied)\b/,
			/^Progress:/,
			/^\s*[\d.]+ ?[kKmM]?B\b/,
			/^\s*$/,
		],
	},
	{
		name: "build",
		matches: /\b(mvn|gradle|gradlew|make|tsc)\b/,
		drop: [
			/^\[INFO\] (Download|Building|---|\s*$)/,
			/^> Task .* (UP-TO-DATE|NO-SOURCE|SKIPPED)$/,
			/^make\[\d+\]: (Entering|Leaving) directory/,
		],
	},
	{
		name: "git",
		matches: /^\s*git\s+(status|pull|fetch|clone|push|checkout|switch)\b/,
		drop: [
			/^\s*\(use "git [^"]+"/,
			/^(remote: )?(Counting|Compressing|Receiving|Resolving|Enumerating|Writing) objects/,
			/^\s*$/,
		],
	},
];

/**
 * Condense `output` of a plain command (no pipe or redirect: the user shaped that output on purpose).
 * Returns undefined when no filter applies or nothing would shrink.
 */
export function minimizeBashOutput(command: string, output: string): MinimizedOutput | undefined {
	if (output.length < MIN_MINIMIZE_CHARS || /[|><]|\bcat\b/.test(command)) return undefined;
	const filter = FILTERS.find((candidate) => candidate.matches.test(command));
	const lines = stripAnsi(output).split("\n");
	const kept: string[] = [];
	let dropped = 0;
	for (const line of lines) {
		if (filter && !KEEP.test(line) && filter.drop.some((pattern) => pattern.test(line))) {
			dropped++;
			continue;
		}
		kept.push(line);
	}
	const collapsed = collapseRepeats(kept);
	const text = collapsed.join("\n");
	// Under 10% saved is not worth changing what the model sees.
	if (text.length > output.length * 0.9) return undefined;
	const name = filter?.name ?? "repeats";
	const note = dropped > 0 ? `[${dropped} progress/passing lines omitted]` : "";
	return { text: note ? `${text}\n${note}` : text, filter: name };
}

/** Runs of the same line (progress spinners, retries) collapse to one line plus a count. */
function collapseRepeats(lines: string[]): string[] {
	const runs: { line: string; count: number }[] = [];
	for (const line of lines) {
		const last = runs.at(-1);
		if (last?.line === line) last.count++;
		else runs.push({ line, count: 1 });
	}
	const out: string[] = [];
	for (const { line, count } of runs) {
		out.push(count > 2 ? `${line}  [repeated ${count} times]` : line);
		if (count === 2) out.push(line);
	}
	return out;
}
