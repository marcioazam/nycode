// Fixtures shared by the autocomplete tests: temp folder trees, the fd binary on PATH and a suggestion call.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CombinedAutocompleteProvider } from "../../src/autocomplete/autocomplete.ts";

// Debian and Ubuntu install fd as `fdfind`; without that name the fd suite would be skipped on those machines.
const resolveFdPath = (): string | null => {
	const command = process.platform === "win32" ? "where" : "which";
	for (const name of ["fd", "fdfind"]) {
		const result = spawnSync(command, [name], { encoding: "utf-8" });
		const firstLine = result.status === 0 ? result.stdout.split(/\r?\n/).find(Boolean) : undefined;
		if (firstLine) return firstLine.trim();
	}
	return null;
};

export type FolderStructure = {
	dirs?: string[];
	files?: Record<string, string>;
};

export const setupFolder = (baseDir: string, structure: FolderStructure = {}): void => {
	const dirs = structure.dirs ?? [];
	const files = structure.files ?? {};

	dirs.forEach((dir) => {
		mkdirSync(join(baseDir, dir), { recursive: true });
	});
	Object.entries(files).forEach(([filePath, contents]) => {
		const fullPath = join(baseDir, filePath);
		mkdirSync(dirname(fullPath), { recursive: true });
		writeFileSync(fullPath, contents);
	});
};

const fdPath = resolveFdPath();
export const isFdInstalled = Boolean(fdPath);

export const requireFdPath = (): string => {
	if (!fdPath) {
		throw new Error("fd is not available");
	}
	return fdPath;
};

export const getSuggestions = (
	provider: CombinedAutocompleteProvider,
	lines: string[],
	cursorLine: number,
	cursorCol: number,
	force: boolean = false,
) => provider.getSuggestions(lines, cursorLine, cursorCol, { signal: new AbortController().signal, force });
