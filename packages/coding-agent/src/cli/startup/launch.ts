// Where a session runs: a new worktree (optionally in a tmux window) or a detached background process.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import chalk from "chalk";
import { spawnDetachedBgProcess } from "../../core/background-sessions/daemon.ts";
import type { BgSessionWorktree } from "../../core/background-sessions/store.ts";
import { SettingsManager } from "../../core/settings/settings-manager.ts";
import { ProjectTrustStore } from "../../core/trust/trust-manager.ts";
import { buildTmuxWorktreeArgs, createWorktree, type ManagedWorktree } from "../../core/worktree/manager.ts";
import { type Args, isSafeWorktreeNameArg } from "../args/args.ts";

function stripWorktreeAndTmuxArgs(args: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			out.push(...args.slice(i));
			break;
		}
		if (arg === "--tmux" || arg.startsWith("--worktree=")) continue;
		if (arg === "-w" || arg === "--worktree") {
			const next = args[i + 1];
			if (next !== undefined && isSafeWorktreeNameArg(next)) i++;
			continue;
		}
		out.push(arg);
	}
	return out;
}

export function parseBgWorktreeEnv(raw: string | undefined): BgSessionWorktree | undefined {
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(raw) as Partial<BgSessionWorktree>;
		if (typeof parsed.dir === "string" && typeof parsed.branch === "string" && typeof parsed.repoRoot === "string") {
			return {
				dir: parsed.dir,
				branch: parsed.branch,
				repoRoot: parsed.repoRoot,
				...(typeof parsed.baseSha === "string" ? { baseSha: parsed.baseSha } : {}),
			};
		}
	} catch {
		// Ignore malformed env
	}
	return undefined;
}

/**
 * `--worktree` (and `--tmux`) and `--background`: creates the worktree and moves into it, or hands the session to a
 * tmux window or a background process and exits. The cwd the session runs in.
 */
export async function enterWorktreeOrStartBackground(
	parsed: Args,
	args: string[],
	startCwd: string,
	agentDir: string,
): Promise<string> {
	let cwd = startCwd;
	let createdWorktree: ManagedWorktree | undefined;
	if (parsed.worktree !== undefined && !parsed.help && parsed.listModels === undefined) {
		const projectTrusted = parsed.projectTrustOverride === true || new ProjectTrustStore(agentDir).get(cwd) === true;
		const wtSettings = SettingsManager.create(cwd, agentDir, { projectTrusted }).getSettings().worktree;
		const wtResult = await createWorktree({
			repoCwd: cwd,
			name: typeof parsed.worktree === "string" ? parsed.worktree : undefined,
			baseRef: wtSettings?.baseRef,
			sparsePaths: wtSettings?.sparsePaths,
			symlinkDirectories: wtSettings?.symlinkDirectories,
			projectTrusted,
		});
		if (wtResult.kind === "error") {
			console.error(chalk.red(`Error: Failed to create worktree: ${wtResult.error}`));
			process.exit(1);
		}
		createdWorktree = wtResult.worktree;
		if (parsed.tmux) {
			const windowName = typeof parsed.worktree === "string" ? parsed.worktree : basename(wtResult.worktree.dir);
			const childArgs = stripWorktreeAndTmuxArgs(args);
			const command = [process.execPath, process.argv[1] ?? "", ...childArgs].filter(Boolean);
			const tmuxArgs = buildTmuxWorktreeArgs({
				worktreeDir: wtResult.worktree.dir,
				windowName,
				command,
			});
			try {
				execFileSync("tmux", tmuxArgs, { cwd: wtResult.worktree.dir, stdio: "inherit" });
			} catch (error: unknown) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(chalk.red(`Error: Failed to open tmux window: ${message}`));
				process.exit(1);
			}
			console.log(`Opened worktree ${wtResult.worktree.dir} in tmux window "${windowName}".`);
			process.exit(0);
		}
		cwd = wtResult.worktree.dir;
		process.chdir(cwd);
	}

	if (parsed.background && !parsed.help && parsed.listModels === undefined && process.env.NYCODE_BG_DAEMON !== "1") {
		const bgId = `bg-${randomUUID().slice(0, 8)}`;
		const childArgs = [process.argv[1] ?? "", ...stripWorktreeAndTmuxArgs(args)].filter(Boolean);
		const bgWorktree: BgSessionWorktree | undefined = createdWorktree
			? {
					dir: createdWorktree.dir,
					branch: createdWorktree.branch,
					repoRoot: createdWorktree.repoRoot,
					baseSha: createdWorktree.baseSha,
				}
			: undefined;
		const spawned = spawnDetachedBgProcess({
			command: process.execPath,
			args: childArgs,
			cwd,
			env: {
				...process.env,
				NYCODE_BG_DAEMON: "1",
				NYCODE_BG_ID: bgId,
				...(bgWorktree ? { NYCODE_BG_WORKTREE: JSON.stringify(bgWorktree) } : {}),
			},
		});
		if (spawned.kind === "error") {
			console.error(chalk.red(`Error: ${spawned.error}`));
			process.exit(1);
		}
		console.log(`Started background session ${bgId} (pid ${spawned.pid})`);
		process.exit(0);
	}
	return cwd;
}
