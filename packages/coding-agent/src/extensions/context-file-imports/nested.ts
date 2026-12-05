import * as path from "node:path";
import { type InstructionLoadEvent, memoryTypeForPath } from "../_shared/events/instruction-events.ts";
import { stripBlockComments } from "../_shared/shell/strip-comments.ts";
import { isExcludedPath } from "./excludes.ts";
import { collectImports, createImportBudget, isUnder, realRoots, rootsForImporter } from "./imports.ts";
import { instructionsBlock, refusedImportsAddition } from "./prompt-blocks.ts";
import { contentSha256, type InstructionFilesMode, readContextFile } from "./sources.ts";

/** Claude context files checked per nested directory, in load order. */
const NESTED_CLAUDE_NAMES = [path.join(".claude", "CLAUDE.md"), "CLAUDE.md", "CLAUDE.local.md"] as const;

/** AGENTS.md context files checked per nested directory (override wins over AGENTS.md / AGENTS.MD). */
const NESTED_AGENTS_NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD"] as const;

/** Everything the on-demand load needs from the session and the tool call, grouped so
 * the per-file worker stays a three-argument function. */
export interface NestedLoadContext {
	home: string;
	cwd: string;
	realCwd: string;
	projectRoot: string;
	excludeGlobs: string[];
	/** The file whose access triggered the load, for trigger_file_path. */
	touched: string;
	/** Paths already in the system prompt, so a nested @import does not repeat one. */
	launchLoaded: string[];
	/** Instruction file loading policy (default: "claude-md-or-agents-md"). */
	instructionFiles?: InstructionFilesMode;
	/** SHA-256 hashes of already-loaded instruction bodies for content deduplication. */
	loadedHashes?: Set<string>;
}

/** One nested context file's block and the instruction loads it should announce, or
 * nothing to attach: absent, excluded, empty, duplicate content, or reaching outside the project. */
function nestedContextBlock(
	file: string,
	dir: string,
	load: NestedLoadContext,
	loaded: ReadonlySet<string>,
): { read: boolean; real?: string; empty?: boolean; text?: string; events?: InstructionLoadEvent[] } {
	if (isExcludedPath(file, load.excludeGlobs, load.home)) return { read: false };
	// The file itself may be a link out of the project, whatever its directory is.
	const [real] = realRoots([file]);
	if (real === undefined || !isUnder(real, [load.realCwd])) return { read: false };
	if (loaded.has(real)) return { read: true, real };
	const content = readContextFile(real);
	if (content === undefined) return { read: false };
	const body = stripBlockComments(content).trim();
	if (body.length === 0) return { read: true, real, empty: true };
	const hash = contentSha256(body);
	if (load.loadedHashes?.has(hash)) {
		return { read: true, real };
	}
	load.loadedHashes?.add(hash);

	// Seed the seen set with launch-time paths and already-loaded nested realpaths so an
	// @import (e.g. CLAUDE.md importing @AGENTS.md) never duplicates already-loaded bodies.
	const seen = new Set([...load.launchLoaded, ...loaded, real]);
	const budget = createImportBudget();
	const imports = collectImports(body, dir, load.home, rootsForImporter(real, load.home, load.cwd), seen, {
		importer: real,
		isExcluded: (absPath) => isExcludedPath(absPath, load.excludeGlobs, load.home),
		budget,
	});
	const keptImports = imports.filter((entry) => {
		const stripped = stripBlockComments(entry.body).trim();
		if (!stripped) return false;
		const entryHash = contentSha256(stripped);
		if (load.loadedHashes?.has(entryHash)) return false;
		load.loadedHashes?.add(entryHash);
		return true;
	});
	return {
		read: true,
		real,
		// The refusal notice rides along, so an import this file names and does not get is
		// as visible here as it is at launch.
		text:
			[
				instructionsBlock(file, body),
				...keptImports.map((entry) => `### ${entry.path}\n\n${stripBlockComments(entry.body)}`),
			].join("\n\n") + refusedImportsAddition(budget.refused),
		events: [
			{
				file_path: file,
				memory_type: memoryTypeForPath(file, load.home, load.projectRoot),
				load_reason: "nested_traversal",
				trigger_file_path: load.touched,
			},
			...keptImports.map((entry) => ({
				file_path: entry.path,
				memory_type: memoryTypeForPath(entry.path, load.home, load.projectRoot),
				load_reason: "include",
				parent_file_path: file,
			})),
		],
	};
}

/** The directories between a touched file and cwd, nearest cwd first.
 *
 * Only the strictly-below range belongs here; cwd's own file is already in the prompt.
 * A file outside cwd contributes nothing. */
function nestedContextDirs(from: string, cwd: string): string[] {
	const dirs: string[] = [];
	let current = from;
	while (current !== cwd && current !== path.dirname(current)) {
		dirs.unshift(current);
		current = path.dirname(current);
	}
	return current === cwd ? dirs : [];
}

/** The blocks and instruction loads for one touched directory. `loaded` is the
 * session's set of already-attached files (lexical and canonical realpaths) and is
 * updated in place, so a file that exists is attached once and a missing one can still appear later. */
export function nestedContextAttachments(
	touchedDir: string,
	load: NestedLoadContext,
	loaded: Set<string>,
	localsApproved: boolean,
): { bodies: string[]; events: InstructionLoadEvent[] } {
	const mode: InstructionFilesMode = load.instructionFiles ?? "claude-md-or-agents-md";
	if (mode === "managed-only") return { bodies: [], events: [] };

	const bodies: string[] = [];
	const events: InstructionLoadEvent[] = [];

	const tryFile = (file: string, dir: string): { read: boolean; empty: boolean } => {
		if (loaded.has(file)) return { read: true, empty: false };
		const block = nestedContextBlock(file, dir, load, loaded);
		if (block.read) {
			loaded.add(file);
			if (block.real !== undefined) loaded.add(block.real);
		}
		if (block.text !== undefined) {
			bodies.push(block.text);
			events.push(...(block.events ?? []));
		}
		return { read: block.read, empty: block.empty === true };
	};

	for (const dir of nestedContextDirs(touchedDir, load.realCwd)) {
		let foundClaudeInDir = false;
		for (const name of NESTED_CLAUDE_NAMES) {
			if (name === "CLAUDE.local.md" && !localsApproved) continue;
			const file = path.join(dir, name);
			const result = tryFile(file, dir);
			if (result.read && !result.empty) foundClaudeInDir = true;
		}
		if (mode === "claude-md") continue;
		if (mode === "claude-md-or-agents-md" && foundClaudeInDir) continue;

		// Prefer first non-empty AGENTS candidate (AGENTS.override.md > AGENTS.md > AGENTS.MD);
		// an empty override falls through to AGENTS.md.
		for (const name of NESTED_AGENTS_NAMES) {
			const file = path.join(dir, name);
			const result = tryFile(file, dir);
			if (result.read && !result.empty) break;
		}
	}

	return { bodies, events };
}
