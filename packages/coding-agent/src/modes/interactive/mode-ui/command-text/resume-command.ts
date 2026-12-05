import * as fs from "node:fs";
import * as path from "node:path";
import { type ProgramResumeCommand, replaceControlCharacters, stripTerminalSequences } from "@nycode/tui";
import { APP_NAME, getAgentDir, usesDefaultAgentDir } from "../../../../config.ts";
import type { SessionManager } from "../../../../core/session/session-manager.ts";
import { pathsEqual, resolvePath } from "../../../../fs/paths.ts";
import { quoteIfNeeded } from "./shell-word.ts";

function formatResumeArg(value: string): string {
	return quoteIfNeeded(replaceControlCharacters(stripTerminalSequences(value)));
}

/** Arguments that open the session in a new process, or undefined while the session has no file to open. */
function getResumeArgs(sessionManager: SessionManager): string[] | undefined {
	if (!sessionManager.isPersisted()) return undefined;

	const sessionFile = sessionManager.getSessionFile();
	if (!sessionFile || !fs.existsSync(sessionFile)) return undefined;

	const args = [APP_NAME];
	if (!usesDefaultAgentDir()) {
		args.push("--agent-dir", resolvePath(getAgentDir()));
	}
	const customSessionDir = sessionManager.getCustomSessionDir();
	if (customSessionDir) {
		args.push("--session-dir", customSessionDir);
	}
	// An ID only finds files in the session directory; a file opened from elsewhere is resumed by its path.
	const inSessionDir = pathsEqual(path.dirname(sessionFile), sessionManager.getSessionDir());
	args.push("--session", inSessionDir ? sessionManager.getSessionId() : sessionFile);
	return args;
}

/** The resume command as shell text for the user to copy. */
export function formatResumeCommand(sessionManager: SessionManager): string | undefined {
	if (!process.stdout.isTTY) return undefined;
	return getResumeArgs(sessionManager)?.map(formatResumeArg).join(" ");
}

/**
 * The command a terminal runs to bring this session back (OSC 7577): the command printed on exit plus the
 * restriction and resource flags nycode was started with, run in the session's directory. Undefined, so the terminal
 * clears it, when there is no session file, or when flags were typed in another directory than the session's:
 * a relative path in them would point elsewhere, and a session without its restrictions must not come back.
 */
export function getProgramResumeCommand(
	sessionManager: SessionManager,
	resumeFlags: readonly string[],
): ProgramResumeCommand | undefined {
	const argv = getResumeArgs(sessionManager);
	if (!argv) return undefined;
	const cwd = sessionManager.getCwd();
	// nycode never changes its working directory, so it is still the one the flags were typed in.
	if (resumeFlags.length > 0 && !pathsEqual(cwd, process.cwd())) return undefined;
	return { argv: [...argv, ...resumeFlags], cwd };
}
