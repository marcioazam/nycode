import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shlexSplit } from "../../core/permissions/guard/shlex.ts";
import { spawnProcess } from "../../process/child-process.ts";
import { stripBom } from "../../text/bom.ts";

export interface ExternalEditorOptions {
	command: string;
	content: string;
}

export type ExternalEditorResult = { status: "complete"; content: string } | { status: "failed"; message: string };

/** Windows splits on whitespace outside double quotes; unlike POSIX shlex, a backslash is literal. */
function windowsEditorCommandWords(command: string): string[] {
	const words: string[] = [];
	let word = "";
	let quoted = false;
	let inQuotes = false;
	for (const ch of command) {
		if (ch === '"') {
			inQuotes = !inQuotes;
			quoted = true;
			continue;
		}
		if (!inQuotes && /\s/.test(ch)) {
			if (word !== "" || quoted) {
				words.push(word);
				word = "";
				quoted = false;
			}
			continue;
		}
		word += ch;
	}
	if (inQuotes) return command.split(" ");
	if (word !== "" || quoted) words.push(word);
	return words;
}

/**
 * `$VISUAL`/`$EDITOR` split into words with shell quoting (`"/Applications/Sublime Text.app/.../subl" -w`);
 * when the quoting is unbalanced, plain spaces as before. On Windows only double quotes group words, so
 * backslashes in paths stay literal.
 */
export function editorCommandWords(command: string): string[] {
	if (process.platform === "win32") return windowsEditorCommandWords(command);
	try {
		return shlexSplit(command, false);
	} catch {
		return command.split(" ");
	}
}

/** A failure of the temp file itself (disk full, editor deleted the file) is a failed edit, never a rejection. */
export async function editInExternalEditor(options: ExternalEditorOptions): Promise<ExternalEditorResult> {
	let directory: string | undefined;
	try {
		directory = mkdtempSync(join(tmpdir(), "nycode-editor-"));
		const filePath = join(directory, "prompt.md");
		writeFileSync(filePath, options.content, "utf-8");
		const [editor = "", ...editorArgs] = editorCommandWords(options.command);
		process.stdout.write(
			`Launching external editor: ${options.command}\nNycode will resume when the editor exits.\n`,
		);

		// Do not use spawnSync here. On Windows, synchronous child_process calls can keep
		// Node/libuv's console input read active after the parent pauses stdin, racing
		// vim/nvim for the console input buffer until Ctrl+C cancels the pending read.
		// Null means the editor could not be launched.
		const exit = await new Promise<number | NodeJS.Signals | null>((resolve) => {
			// The editor inherits Nycode's cwd so project-relative paths, integrated terminals,
			// and similar editor features keep working. A long cwd can break Windows editors:
			// Windows rejects working directories over MAX_PATH, and WSL launches Windows
			// editors (code, notepad.exe) from the cwd's \\wsl.localhost\... path (#11592).
			// The cwd is intentionally not changed; failures are reported to the user instead.
			const child = spawnProcess(editor, [...editorArgs, filePath], {
				stdio: "inherit",
			});
			child.on("error", () => resolve(null));
			child.on("close", (code, signal) => resolve(code ?? signal));
		});

		if (exit === null) {
			return { status: "failed", message: `Failed to launch external editor: ${options.command}` };
		}
		if (exit !== 0) {
			return {
				status: "failed",
				message: `External editor exited with ${typeof exit === "number" ? `code ${exit}` : exit}; prompt unchanged`,
			};
		}

		return { status: "complete", content: stripBom(readFileSync(filePath, "utf-8")).replace(/\n$/, "") };
	} catch (error) {
		// Callers start the editor from key handlers, where a thrown error would crash nycode. A full or
		// unwritable temp dir lands here.
		return {
			status: "failed",
			message: `External editor failed: ${error instanceof Error ? error.message : String(error)}; prompt unchanged`,
		};
	} finally {
		try {
			if (directory) rmSync(directory, { recursive: true, force: true });
		} catch {
			// Cleanup is best effort.
		}
	}
}
