// Path resolution of a patch and the per-file `edit`/`write` calls it stands for: the permission gate and the
// PreToolUse/PostToolUse hooks cannot see inside a patch, so they judge each of these instead.

import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveToCwd } from "../../../core/tools/path-resolution.ts";
import { type PatchOp, parsePatch } from "./parser.ts";

/** A patch operation with its paths resolved to absolute ones; `display` paths are as the patch wrote them. */
export interface ResolvedOp {
	op: PatchOp;
	abs: string;
	moveAbs: string | undefined;
}

/** One file of a patch as the `edit` or `write` call it is judged as (Nycode input shape, absolute real path). */
export type FileCall =
	| { tool: "edit"; input: { path: string; edits: Array<{ oldText: string; newText: string }> } }
	| { tool: "write"; input: { path: string; content: string } };

/**
 * Resolve the patch's paths to real ones and refuse any that leave the working directory, symlinks included. Real
 * paths also make two spellings of one file collide in the duplicate check and in the mutation queues.
 */
export async function resolveOp(op: PatchOp, cwd: string, realCwd: string): Promise<ResolvedOp> {
	const inside = async (path: string): Promise<string> => {
		const abs = await canonical(resolveToCwd(path, cwd));
		const rel = relative(realCwd, abs);
		if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
			throw new Error(
				`Patch path "${path}" is outside the working directory; apply_patch only changes files inside it.`,
			);
		}
		return abs;
	};
	const moveAbs = op.kind === "update" && op.moveTo ? await inside(op.moveTo) : undefined;
	return { op, abs: await inside(op.path), moveAbs };
}

const MAX_SYMLINK_HOPS = 40;

/** `abs` with its nearest existing ancestor resolved through symlinks; dangling symlinks are followed
 * up to a hop limit so a link targeting a missing path outside `cwd` cannot bypass confinement. */
export async function canonical(abs: string, depth = 0): Promise<string> {
	if (depth > MAX_SYMLINK_HOPS) {
		throw new Error(`Too many levels of symbolic links while resolving "${abs}"`);
	}
	try {
		return await realpath(abs);
	} catch {
		let linkTarget: string | undefined;
		try {
			const stat = await lstat(abs);
			if (stat.isSymbolicLink()) linkTarget = await readlink(abs);
		} catch {
			// Path does not exist even as a dangling symlink; resolve its parent instead.
		}
		if (linkTarget !== undefined) {
			return await canonical(resolve(dirname(abs), linkTarget), depth + 1);
		}
		const parent = dirname(abs);
		return parent === abs ? abs : join(await canonical(parent, depth), basename(abs));
	}
}

/** A created file is a Write, a changed, moved or deleted one an Edit, a move target a Write. */
export function fileCalls(ops: ResolvedOp[]): FileCall[] {
	const calls: FileCall[] = [];
	for (const { op, abs, moveAbs } of ops) {
		if (op.kind === "add") {
			calls.push({ tool: "write", input: { path: abs, content: `${op.lines.join("\n")}\n` } });
		} else if (op.kind === "delete") {
			calls.push({ tool: "edit", input: { path: abs, edits: [{ oldText: "", newText: "" }] } });
		} else {
			const added = op.chunks.flatMap((c) => c.lines.filter((l) => l.kind === "add").map((l) => l.text));
			const removed = op.chunks.flatMap((c) => c.lines.filter((l) => l.kind === "del").map((l) => l.text));
			calls.push({
				tool: "edit",
				input: { path: abs, edits: [{ oldText: removed.join("\n"), newText: added.join("\n") }] },
			});
			if (moveAbs !== undefined) calls.push({ tool: "write", input: { path: moveAbs, content: "" } });
		}
	}
	return calls;
}

/**
 * The per-file calls of a raw `apply_patch` input, for the hooks. A patch that does not parse or leaves `cwd` yields
 * none: the tool refuses it itself before writing, so there is nothing for a hook to judge.
 */
export async function patchFileCalls(patchText: string, cwd: string): Promise<FileCall[]> {
	try {
		const realCwd = await canonical(cwd);
		return fileCalls(await Promise.all(parsePatch(patchText).map((op) => resolveOp(op, cwd, realCwd))));
	} catch {
		return [];
	}
}
