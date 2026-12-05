// Plans and commits a parsed patch: every file is read and every hunk located before anything is written, and a
// failure while writing puts the files already written back.

import { mkdir, readFile, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { TextDecoder } from "node:util";
import type { FileStamp } from "../../core/tools/read/file-read-state.ts";
import { atomicWriteFile } from "../../fs/atomic-write.ts";
import type { ResolvedOp } from "../_shared/patch/calls.ts";
import { applyChunks } from "./hunks.ts";

/** One file-system effect of a patch; `before` is what the file held, for rollback. */
export type FileChange =
	| { kind: "write"; abs: string; display: string; content: string; before: Buffer | undefined }
	| { kind: "delete"; abs: string; display: string; before: Buffer };

/** The files a patch would change, in the order they are written, and one summary line per operation. */
export interface PatchPlan {
	changes: FileChange[];
	summary: string[];
}

/** Reads every file the patch touches and computes the result; throws, writing nothing, if any operation cannot apply. */
export async function planPatch(
	ops: ResolvedOp[],
	staleReason: (abs: string, stamp: FileStamp) => string | undefined,
): Promise<PatchPlan> {
	const seen = new Set<string>();
	for (const { op, abs, moveAbs } of ops) {
		for (const target of moveAbs === undefined ? [abs] : [abs, moveAbs]) {
			if (seen.has(target))
				throw new Error(`Patch touches ${op.path} more than once; merge its operations into one.`);
			seen.add(target);
		}
	}

	const changes: FileChange[] = [];
	const summary: string[] = [];
	for (const { op, abs, moveAbs } of ops) {
		switch (op.kind) {
			case "add": {
				if ((await readExisting(abs, op.path)) !== undefined) {
					throw new Error(`Cannot add ${op.path}: the file already exists. Use "*** Update File:" to change it.`);
				}
				const content = op.lines.length === 0 ? "" : `${op.lines.join("\n")}\n`;
				changes.push({ kind: "write", abs, display: op.path, content, before: undefined });
				summary.push(`A ${op.path}`);
				break;
			}
			case "delete": {
				const before = await readOrThrow(abs, op.path, "delete", staleReason);
				changes.push({ kind: "delete", abs, display: op.path, before: before.buffer });
				summary.push(`D ${op.path}`);
				break;
			}
			case "update": {
				const before = await readOrThrow(abs, op.path, "update", staleReason);
				const content = applyChunks(before.text, op.chunks, op.path);
				if (moveAbs === undefined) {
					changes.push({ kind: "write", abs, display: op.path, content, before: before.buffer });
					summary.push(`M ${op.path}`);
					break;
				}
				if ((await readExisting(moveAbs, op.moveTo ?? "")) !== undefined) {
					throw new Error(`Cannot move ${op.path} to ${op.moveTo}: that file already exists.`);
				}
				changes.push({ kind: "write", abs: moveAbs, display: op.moveTo ?? "", content, before: undefined });
				changes.push({ kind: "delete", abs, display: op.path, before: before.buffer });
				summary.push(`R ${op.path} -> ${op.moveTo}`);
				break;
			}
		}
	}
	// Writes first, deletes last: a failed write leaves every source file in place.
	return {
		changes: [...changes.filter((c) => c.kind === "write"), ...changes.filter((c) => c.kind === "delete")],
		summary,
	};
}

/** Writes the planned changes, each file atomically; on a failure the earlier ones are undone and the error rethrown. */
export async function commitChanges(changes: FileChange[]): Promise<void> {
	const undo: Array<() => Promise<void>> = [];
	try {
		for (const change of changes) {
			if (change.kind === "write") {
				await mkdir(dirname(change.abs), { recursive: true });
				await atomicWriteFile(change.abs, change.content);
				undo.push(() => (change.before ? atomicWriteFile(change.abs, change.before) : unlink(change.abs)));
			} else {
				await unlink(change.abs);
				undo.push(() => atomicWriteFile(change.abs, change.before));
			}
		}
	} catch (error) {
		for (const step of undo.reverse()) {
			// Best-effort rollback: preserve the original write failure.
			await step().catch(() => {});
		}
		throw error;
	}
}

interface FileText {
	text: string;
	buffer: Buffer;
}

/** The file's text, or undefined when it does not exist; other failures (a directory, permissions) throw. */
async function readExisting(abs: string, display: string): Promise<FileText | undefined> {
	let buffer: Buffer;
	try {
		buffer = await readFile(abs);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new Error(`Cannot read ${display}: ${(error as Error).message}`);
	}
	if (buffer.includes(0x00)) throw new Error(`Cannot patch binary file ${display}.`);
	try {
		return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer), buffer };
	} catch {
		throw new Error(`Cannot patch non-UTF-8 file ${display}.`);
	}
}

async function readOrThrow(
	abs: string,
	display: string,
	verb: string,
	staleReason: (abs: string, stamp: FileStamp) => string | undefined,
): Promise<FileText> {
	const file = await readExisting(abs, display);
	if (!file) throw new Error(`Cannot ${verb} ${display}: the file does not exist.`);
	const info = await stat(abs);
	const reason = staleReason(abs, { mtimeMs: info.mtimeMs, size: info.size });
	if (reason) throw new Error(`Could not ${verb} ${display}: ${reason}.`);
	return file;
}
