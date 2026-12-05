// Which session a run opens: `--session`, `--resume`, `--continue`, `--fork`, `--session-id`, or a new one.

import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import * as os from "node:os";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import chalk from "chalk";
import { assertValidSessionId, SessionManager } from "../../core/session/session-manager.ts";
import type { SettingsManager } from "../../core/settings/settings-manager.ts";
import type { AppMode } from "../../core/trust/project-trust.ts";
import { type PrRef, type PrSessionCandidate, parsePrRef, resolveFromPr } from "../../core/worktree/manager.ts";
import { resolvePath } from "../../fs/paths.ts";
import { stopThemeWatcher } from "../../modes/interactive/theme/theme.ts";
import type { Args } from "../args/args.ts";
import { selectSession } from "../startup-tui/session-picker.ts";

function extractSessionPrRef(session: { name?: string; allMessagesText?: string; prRef?: PrRef }): PrRef | undefined {
	if (session.prRef) return session.prRef;
	for (const text of [session.name, session.allMessagesText]) {
		if (!text) continue;
		const match = text.match(
			/https?:\/\/(?:(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+|[^/\s]*gitlab[^/\s]*\/.+?\/-\/merge_requests\/\d+|(?:www\.)?bitbucket\.org\/[^/\s]+\/[^/\s]+\/pull-requests\/\d+)/i,
		);
		if (match) {
			const parsed = parsePrRef(match[0]);
			if (parsed) return parsed;
		}
	}
	return undefined;
}

/** Result from resolving a session argument */
type ResolvedSession =
	| { type: "path"; path: string } // Direct file path
	| { type: "local"; path: string } // Found in current project
	| { type: "global"; path: string; cwd: string } // Found in different project
	| { type: "not_found"; arg: string }; // Not found anywhere

/**
 * Resolve a session argument to a file path.
 * If it looks like a path, use as-is. Otherwise try to match as session ID prefix.
 */
function findLocalSessionByExactId(
	sessionId: string,
	cwd: string,
	sessionDir?: string,
): { type: "local"; path: string } | undefined {
	const path = SessionManager.findById(cwd, sessionId, sessionDir);
	return path ? { type: "local", path } : undefined;
}

async function resolveSessionPath(sessionArg: string, cwd: string, sessionDir?: string): Promise<ResolvedSession> {
	// If it looks like a file path, resolve it before handing it to the session manager.
	if (sessionArg.includes("/") || sessionArg.includes("\\") || sessionArg.endsWith(".jsonl")) {
		return { type: "path", path: resolvePath(sessionArg, cwd) };
	}

	// Exact IDs only require reading session headers. Fall back to the full
	// metadata listing for prefix matches.
	const exactLocalMatch = findLocalSessionByExactId(sessionArg, cwd, sessionDir);
	if (exactLocalMatch) {
		return exactLocalMatch;
	}

	const localSessions = await SessionManager.list(cwd, sessionDir);
	const localMatch = localSessions.find((s) => s.id.startsWith(sessionArg));

	if (localMatch) {
		return { type: "local", path: localMatch.path };
	}

	// Try global search across all projects
	const allSessions = await SessionManager.listAll(sessionDir);
	const globalMatch =
		allSessions.find((s) => s.id === sessionArg) ?? allSessions.find((s) => s.id.startsWith(sessionArg));

	if (globalMatch) {
		return { type: "global", path: globalMatch.path, cwd: globalMatch.cwd };
	}

	// Not found anywhere
	return { type: "not_found", arg: sessionArg };
}

/** Prompt user for yes/no confirmation */
async function promptConfirm(message: string): Promise<boolean> {
	return new Promise((resolve) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		rl.question(`${message} [y/N] `, (answer) => {
			rl.close();
			resolve(answer.toLowerCase() === "y" || answer.toLowerCase() === "yes");
		});
	});
}

export function validateForkFlags(parsed: Args): void {
	if (!parsed.fork) return;

	const conflictingFlags = [
		parsed.session ? "--session" : undefined,
		parsed.continue ? "--continue" : undefined,
		parsed.resume ? "--resume" : undefined,
		parsed.noSession ? "--no-session" : undefined,
	].filter((flag): flag is string => flag !== undefined);

	if (conflictingFlags.length > 0) {
		console.error(chalk.red(`Error: --fork cannot be combined with ${conflictingFlags.join(", ")}`));
		process.exit(1);
	}
}

export function validateSessionIdFlags(parsed: Args): void {
	if (parsed.sessionId === undefined) return;

	const conflictingFlags = [
		parsed.session ? "--session" : undefined,
		parsed.continue ? "--continue" : undefined,
		parsed.resume ? "--resume" : undefined,
	].filter((flag): flag is string => flag !== undefined);

	if (conflictingFlags.length > 0) {
		console.error(chalk.red(`Error: --session-id cannot be combined with ${conflictingFlags.join(", ")}`));
		process.exit(1);
	}

	try {
		assertValidSessionId(parsed.sessionId);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: ${message}`));
		process.exit(1);
	}
}

export function openSessionOrExit(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
	try {
		return SessionManager.open(path, sessionDir, cwdOverride);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: ${message}`));
		process.exit(1);
	}
}

export function readPromptFileOrExit(promptFile: string, cwd: string): string {
	const resolvedPath = resolvePath(promptFile, cwd);
	let content: string;
	try {
		content = readFileSync(resolvedPath, "utf-8");
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: Failed to read --prompt-file "${promptFile}": ${message}`));
		process.exit(1);
	}
	const tmpRoot = resolve(os.tmpdir());
	const rel = relative(tmpRoot, resolvedPath);
	const isInsideTmp = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
	if (isInsideTmp && basename(resolvedPath).startsWith("nycode-prompt-")) {
		try {
			unlinkSync(resolvedPath);
		} catch {
			// ignore cleanup errors
		}
	}
	return content;
}

export function forkSessionOrExit(
	sourcePath: string,
	cwd: string,
	sessionDir?: string,
	sessionId?: string,
): SessionManager {
	try {
		return SessionManager.forkFrom(sourcePath, cwd, sessionDir, { id: sessionId });
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(chalk.red(`Error: ${message}`));
		process.exit(1);
	}
}

export async function createSessionManager(
	parsed: Args,
	cwd: string,
	sessionDir: string | undefined,
	settingsManager: SettingsManager,
	appMode: AppMode = "interactive",
): Promise<SessionManager> {
	if (parsed.noSession || parsed.help || parsed.listModels !== undefined) {
		return SessionManager.inMemory(cwd, parsed.sessionId !== undefined ? { id: parsed.sessionId } : undefined);
	}

	if (parsed.fork) {
		if (parsed.sessionId) {
			const existingTarget = findLocalSessionByExactId(parsed.sessionId, cwd, sessionDir);
			if (existingTarget) {
				console.error(chalk.red(`Session already exists with id '${parsed.sessionId}'`));
				process.exit(1);
			}
		}

		const resolved = await resolveSessionPath(parsed.fork, cwd, sessionDir);

		switch (resolved.type) {
			case "path":
			case "local":
			case "global":
				return forkSessionOrExit(resolved.path, cwd, sessionDir, parsed.sessionId);

			case "not_found":
				console.error(chalk.red(`No session found matching '${resolved.arg}'`));
				process.exit(1);
		}
	}

	if (parsed.session) {
		const resolved = await resolveSessionPath(parsed.session, cwd, sessionDir);

		switch (resolved.type) {
			case "path":
			case "local":
				return openSessionOrExit(resolved.path, sessionDir);

			case "global": {
				if (appMode !== "interactive") {
					console.error(
						chalk.red(
							`Session '${parsed.session}' belongs to a different project (${resolved.cwd}). Pass --fork ${parsed.session} to fork it into the current directory in non-interactive mode.`,
						),
					);
					process.exit(1);
				}
				console.error(chalk.yellow(`Session found in different project: ${resolved.cwd}`));
				const shouldFork = await promptConfirm("Fork this session into current directory?");
				if (!shouldFork) {
					console.error(chalk.dim("Aborted."));
					process.exit(0);
				}
				return forkSessionOrExit(resolved.path, cwd, sessionDir);
			}

			case "not_found":
				console.error(chalk.red(`No session found matching '${resolved.arg}'`));
				process.exit(1);
		}
	}

	if (parsed.fromPr !== undefined) {
		const localSessions = await SessionManager.list(cwd, sessionDir);
		const allSessions = await SessionManager.listAll(sessionDir);
		const seenPaths = new Set<string>();
		const candidates: PrSessionCandidate[] = [];
		for (const s of [...localSessions, ...allSessions]) {
			if (seenPaths.has(s.path)) continue;
			seenPaths.add(s.path);
			candidates.push({
				id: s.id,
				path: s.path,
				name: s.name,
				cwd: s.cwd,
				prRef: extractSessionPrRef(s as { name?: string; allMessagesText?: string; prRef?: PrRef }),
			});
		}
		const resolved = await resolveFromPr({
			cwd,
			value: typeof parsed.fromPr === "string" ? parsed.fromPr : undefined,
			sessions: candidates,
		});
		if (resolved.kind === "matched") {
			return openSessionOrExit(resolved.session.path, sessionDir);
		}
		if (resolved.prRef?.branch) {
			try {
				execFileSync("git", ["checkout", resolved.prRef.branch], { cwd, stdio: "inherit" });
			} catch {
				if (resolved.prRef.number !== undefined) {
					try {
						execFileSync("gh", ["pr", "checkout", String(resolved.prRef.number)], { cwd, stdio: "inherit" });
					} catch (error: unknown) {
						const message = error instanceof Error ? error.message : String(error);
						console.error(chalk.red(`Error: ${resolved.reason} (checkout failed: ${message})`));
						process.exit(1);
					}
				} else {
					console.error(chalk.red(`Error: ${resolved.reason}`));
					process.exit(1);
				}
			}
			console.error(
				chalk.dim(
					`No existing session linked to PR ${resolved.prRef.url}; checked out branch ${resolved.prRef.branch} for a new session.`,
				),
			);
			return SessionManager.create(cwd, sessionDir, { id: parsed.sessionId });
		}
		console.error(chalk.red(`Error: ${resolved.reason}`));
		process.exit(1);
	}

	if (parsed.resume) {
		if (appMode !== "interactive") {
			console.error(
				chalk.red(
					"Error: --resume requires an interactive terminal. Use --session <id> or --continue in non-interactive mode.",
				),
			);
			process.exit(1);
		}
		try {
			const selectedPath = await selectSession(
				(onProgress, signal) => SessionManager.list(cwd, sessionDir, onProgress, signal),
				(onProgress, signal) => SessionManager.listAll(sessionDir, onProgress, signal),
				settingsManager,
			);
			if (!selectedPath) {
				console.log(chalk.dim("No session selected"));
				process.exit(0);
			}
			return SessionManager.open(selectedPath, sessionDir);
		} finally {
			stopThemeWatcher();
		}
	}

	if (parsed.continue) {
		return SessionManager.continueRecent(cwd, sessionDir);
	}

	if (parsed.sessionId) {
		const existingSession = findLocalSessionByExactId(parsed.sessionId, cwd, sessionDir);
		if (existingSession) {
			return SessionManager.open(existingSession.path, sessionDir);
		}
		console.error(
			chalk.yellow(
				`Warning: No project session found with id '${parsed.sessionId}'; creating a new session with that id.`,
			),
		);
	}

	return SessionManager.create(cwd, sessionDir, { id: parsed.sessionId });
}
