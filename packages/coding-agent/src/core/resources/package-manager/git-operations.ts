import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { GitSource } from "../../../git/git-url.ts";
import { isOfflineModeEnabled } from "../../../management-http/offline-mode.ts";
import { stripBom } from "../../../text/bom.ts";
import { commandOps, NETWORK_TIMEOUT_MS, runStateCommand } from "./command-runner.ts";
import { ensureGitIgnore, getGitDependencyInstallArgs, npmOps } from "./npm-operations.ts";
import { refuseGitOperand } from "./source-parsing.ts";
import {
	emitProgress,
	getGitInstallPath,
	getGitInstallRoot,
	type LocalGitUpdateTarget,
	type PackageManagerState,
	type SourceScope,
	withProgress,
} from "./types.ts";

export async function getGitHead(targetDir: string): Promise<string | undefined> {
	if (!existsSync(targetDir)) return undefined;
	try {
		const head = await commandOps.runCommandCapture("git", ["rev-parse", "HEAD"], {
			cwd: targetDir,
			timeoutMs: NETWORK_TIMEOUT_MS,
		});
		return head.trim() || undefined;
	} catch {
		return undefined;
	}
}

export function runGitRemoteCommand(installedPath: string, args: string[]): Promise<string> {
	return commandOps.runCommandCapture("git", args, {
		cwd: installedPath,
		timeoutMs: NETWORK_TIMEOUT_MS,
		env: {
			GIT_TERMINAL_PROMPT: "0",
		},
	});
}

export async function getGitUpstreamRef(installedPath: string): Promise<string | undefined> {
	try {
		const upstream = await commandOps.runCommandCapture("git", ["rev-parse", "--abbrev-ref", "@{upstream}"], {
			cwd: installedPath,
			timeoutMs: NETWORK_TIMEOUT_MS,
		});
		const trimmed = upstream.trim();
		if (!trimmed.startsWith("origin/")) {
			return undefined;
		}
		const branch = trimmed.slice("origin/".length);
		return branch ? `refs/heads/${branch}` : undefined;
	} catch {
		return undefined;
	}
}

export async function getRemoteGitHead(installedPath: string): Promise<string> {
	const upstreamRef = await getGitUpstreamRef(installedPath);
	if (upstreamRef) {
		const remoteHead = await runGitRemoteCommand(installedPath, ["ls-remote", "origin", upstreamRef]);
		const match = remoteHead.match(/^([0-9a-f]{40})\s+/m);
		if (match?.[1]) {
			return match[1];
		}
	}

	const remoteHead = await runGitRemoteCommand(installedPath, ["ls-remote", "origin", "HEAD"]);
	const match = remoteHead.match(/^([0-9a-f]{40})\s+HEAD$/m);
	if (!match?.[1]) {
		throw new Error("Failed to determine remote HEAD");
	}
	return match[1];
}

export async function gitHasAvailableUpdate(installedPath: string): Promise<boolean> {
	if (isOfflineModeEnabled()) {
		return false;
	}

	try {
		const localHead = await commandOps.runCommandCapture("git", ["rev-parse", "HEAD"], {
			cwd: installedPath,
			timeoutMs: NETWORK_TIMEOUT_MS,
		});
		const remoteHead = await gitOps.getRemoteGitHead(installedPath);
		return localHead.trim() !== remoteHead.trim();
	} catch {
		return false;
	}
}

export async function getLocalGitUpdateTarget(
	state: PackageManagerState,
	installedPath: string,
): Promise<LocalGitUpdateTarget> {
	try {
		const upstream = await commandOps.runCommandCapture("git", ["rev-parse", "--abbrev-ref", "@{upstream}"], {
			cwd: installedPath,
			timeoutMs: NETWORK_TIMEOUT_MS,
		});
		const trimmedUpstream = upstream.trim();
		if (!trimmedUpstream.startsWith("origin/")) {
			throw new Error(`Unsupported upstream remote: ${trimmedUpstream}`);
		}
		const branch = trimmedUpstream.slice("origin/".length);
		if (!branch) {
			throw new Error("Missing upstream branch name");
		}
		const head = await commandOps.runCommandCapture("git", ["rev-parse", "@{upstream}"], {
			cwd: installedPath,
			timeoutMs: NETWORK_TIMEOUT_MS,
		});
		return {
			ref: "@{upstream}",
			head,
			fetchArgs: ["fetch", "--prune", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
		};
	} catch {
		await runStateCommand(state, "git", ["remote", "set-head", "origin", "-a"], { cwd: installedPath }).catch(
			() => {},
		);
		const head = await commandOps.runCommandCapture("git", ["rev-parse", "origin/HEAD"], {
			cwd: installedPath,
			timeoutMs: NETWORK_TIMEOUT_MS,
		});
		const originHeadRef = await commandOps
			.runCommandCapture("git", ["symbolic-ref", "refs/remotes/origin/HEAD"], {
				cwd: installedPath,
				timeoutMs: NETWORK_TIMEOUT_MS,
			})
			.catch(() => "");
		const branch = originHeadRef.trim().replace(/^refs\/remotes\/origin\//, "");
		if (branch) {
			return {
				ref: "origin/HEAD",
				head,
				fetchArgs: [
					"fetch",
					"--prune",
					"--no-tags",
					"origin",
					`+refs/heads/${branch}:refs/remotes/origin/${branch}`,
				],
			};
		}
		return {
			ref: "origin/HEAD",
			head,
			fetchArgs: ["fetch", "--prune", "--no-tags", "origin", "+HEAD:refs/remotes/origin/HEAD"],
		};
	}
}

/** Fetch args for a pinned ref. `--` ends options, so the ref cannot select `--upload-pack`. */
export function pinnedRefFetchArgs(ref: string): string[] {
	refuseGitOperand(ref);
	return ["fetch", "--", "origin", ref];
}

export function hasMissingGitDependencies(targetDir: string): boolean {
	const packageJsonPath = join(targetDir, "package.json");
	if (!existsSync(packageJsonPath)) return false;

	try {
		const manifest = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8"))) as { dependencies?: unknown };
		if (!manifest.dependencies || typeof manifest.dependencies !== "object" || Array.isArray(manifest.dependencies)) {
			return false;
		}

		const nodeModulesDir = resolve(targetDir, "node_modules");
		return Object.keys(manifest.dependencies).some((name) => {
			const dependencyPath = resolve(nodeModulesDir, name);
			if (!dependencyPath.startsWith(`${nodeModulesDir}${sep}`)) return false;
			return !existsSync(dependencyPath);
		});
	} catch {
		return false;
	}
}

async function repairMissingGitDependencies(state: PackageManagerState, targetDir: string): Promise<void> {
	if (!hasMissingGitDependencies(targetDir)) return;
	await npmOps.runNpmCommand(state, getGitDependencyInstallArgs(state), { cwd: targetDir });
}

export function getGitUpdateMarkerPath(targetDir: string): string {
	return join(dirname(targetDir), `.${basename(targetDir)}.nycode-update-incomplete`);
}

function nextGitStagingToken(targetDir: string): string {
	const base = `${Date.now()}`;
	if (!existsSync(`${targetDir}.stage.${base}`) && !existsSync(`${targetDir}.backup.${base}`)) {
		return base;
	}
	for (let index = 1; ; index++) {
		const candidate = `${base}-${index}`;
		if (!existsSync(`${targetDir}.stage.${candidate}`) && !existsSync(`${targetDir}.backup.${candidate}`)) {
			return candidate;
		}
	}
}

async function cleanAndInstallGitDependenciesInDir(
	state: PackageManagerState,
	workDir: string,
	displayDir: string,
): Promise<boolean> {
	// Clean untracked files (extensions should be pristine). On Windows, files loaded by
	// another process (e.g. a native module of this extension in another Nycode session) cannot
	// be deleted, so git clean fails. Still install dependencies for the new commit, and return
	// false so the caller keeps the incomplete marker to retry the clean on the next update.
	let cleaned = true;
	try {
		await runStateCommand(state, "git", ["clean", "-fdx"], { cwd: workDir });
	} catch (error) {
		cleaned = false;
		const reason = error instanceof Error ? error.message : String(error);
		emitProgress(state, {
			type: "progress",
			action: "update",
			source: displayDir,
			message: `Could not remove all untracked files in ${displayDir} (${reason}). Files may be in use by another Nycode session; close it and run the update again.`,
		});
	}

	const packageJsonPath = join(workDir, "package.json");
	if (existsSync(packageJsonPath)) {
		await npmOps.runNpmCommand(state, getGitDependencyInstallArgs(state), { cwd: workDir });
	}
	return cleaned;
}

async function cleanAndInstallGitDependencies(
	state: PackageManagerState,
	targetDir: string,
	markerPath: string,
): Promise<void> {
	const cleaned = await cleanAndInstallGitDependenciesInDir(state, targetDir, targetDir);
	if (cleaned) {
		rmSync(markerPath, { force: true });
	}
}

export async function ensureGitRef(
	state: PackageManagerState,
	targetDir: string,
	fetchArgs: string[],
	ref: string,
): Promise<void> {
	// Fetch only the ref we will reset to, avoiding unrelated branch/tag noise.
	await runStateCommand(state, "git", fetchArgs, { cwd: targetDir });

	const localHead = await commandOps.runCommandCapture("git", ["rev-parse", "HEAD"], {
		cwd: targetDir,
		timeoutMs: NETWORK_TIMEOUT_MS,
	});
	const commitRef = `${ref}^{commit}`;
	const targetHead = await commandOps.runCommandCapture("git", ["rev-parse", commitRef], {
		cwd: targetDir,
		timeoutMs: NETWORK_TIMEOUT_MS,
	});
	const markerPath = getGitUpdateMarkerPath(targetDir);
	const headChanged = localHead.trim() !== targetHead.trim();
	const needsClean = existsSync(markerPath);
	const needsRepair = !headChanged && !needsClean && hasMissingGitDependencies(targetDir);
	if (!headChanged && !needsClean && !needsRepair) {
		return;
	}

	if (!existsSync(join(targetDir, ".git"))) {
		if (!headChanged) {
			if (needsClean) {
				await cleanAndInstallGitDependencies(state, targetDir, markerPath);
			} else {
				await repairMissingGitDependencies(state, targetDir);
			}
			return;
		}
		writeFileSync(markerPath, "", "utf-8");
		await runStateCommand(state, "git", ["reset", "--hard", commitRef], { cwd: targetDir });
		await cleanAndInstallGitDependencies(state, targetDir, markerPath);
		return;
	}

	const token = nextGitStagingToken(targetDir);
	const stageDir = `${targetDir}.stage.${token}`;
	const backupDir = `${targetDir}.backup.${token}`;
	try {
		cpSync(targetDir, stageDir, { recursive: true, verbatimSymlinks: true });
		let cleaned = true;
		if (headChanged) {
			await runStateCommand(state, "git", ["reset", "--hard", commitRef], { cwd: stageDir });
			cleaned = await cleanAndInstallGitDependenciesInDir(state, stageDir, targetDir);
		} else if (needsClean) {
			cleaned = await cleanAndInstallGitDependenciesInDir(state, stageDir, targetDir);
		} else {
			await npmOps.runNpmCommand(state, getGitDependencyInstallArgs(state), { cwd: stageDir });
		}

		let movedLiveToBackup = false;
		try {
			commandOps.renameGitDirectory(targetDir, backupDir);
			movedLiveToBackup = true;
			commandOps.renameGitDirectory(stageDir, targetDir);
		} catch (activationError) {
			if (movedLiveToBackup && !existsSync(targetDir) && existsSync(backupDir)) {
				try {
					commandOps.renameGitDirectory(backupDir, targetDir);
				} catch (restoreError) {
					throw new AggregateError(
						[activationError, restoreError],
						`Failed to activate staged git update for ${targetDir} and failed to restore backup`,
					);
				}
			}
			throw activationError;
		}

		rmSync(backupDir, { recursive: true, force: true });
		if (cleaned) {
			rmSync(markerPath, { force: true });
		} else {
			writeFileSync(markerPath, "", "utf-8");
		}
	} finally {
		rmSync(stageDir, { recursive: true, force: true });
	}
}

export function pruneEmptyGitParents(targetDir: string, installRoot: string | undefined): void {
	if (!installRoot) return;
	const resolvedRoot = resolve(installRoot);
	let current = dirname(targetDir);
	while (current.startsWith(resolvedRoot) && current !== resolvedRoot) {
		if (!existsSync(current)) {
			current = dirname(current);
			continue;
		}
		const entries = readdirSync(current);
		if (entries.length > 0) {
			break;
		}
		try {
			rmSync(current, { recursive: true, force: true });
		} catch {
			break;
		}
		current = dirname(current);
	}
}

export async function installGit(
	state: PackageManagerState,
	source: GitSource,
	scope: SourceScope,
	allowScripts?: boolean,
): Promise<void> {
	const targetDir = getGitInstallPath(state, source, scope);
	if (existsSync(targetDir)) {
		if (source.ref) {
			await ensureGitRef(state, targetDir, pinnedRefFetchArgs(source.ref), "FETCH_HEAD");
			return;
		}
		const target = await gitOps.getLocalGitUpdateTarget(state, targetDir);
		await ensureGitRef(state, targetDir, target.fetchArgs, target.ref);
		return;
	}
	const gitRoot = getGitInstallRoot(state, scope);
	if (gitRoot) {
		ensureGitIgnore(gitRoot);
	}
	mkdirSync(dirname(targetDir), { recursive: true });
	rmSync(getGitUpdateMarkerPath(targetDir), { force: true });

	try {
		refuseGitOperand(source.repo);
		await runStateCommand(state, "git", ["-c", "protocol.ext.allow=never", "clone", "--", source.repo, targetDir]);
		if (source.ref) {
			refuseGitOperand(source.ref);
			await runStateCommand(state, "git", ["checkout", source.ref], { cwd: targetDir });
		}
		const packageJsonPath = join(targetDir, "package.json");
		if (existsSync(packageJsonPath)) {
			await npmOps.runNpmCommand(state, getGitDependencyInstallArgs(state, allowScripts), { cwd: targetDir });
		}
	} catch (error) {
		rmSync(targetDir, { recursive: true, force: true });
		pruneEmptyGitParents(targetDir, gitRoot);
		throw error;
	}
}

export async function updateGit(state: PackageManagerState, source: GitSource, scope: SourceScope): Promise<void> {
	refuseGitOperand(source.repo);
	const targetDir = getGitInstallPath(state, source, scope);
	if (!existsSync(targetDir)) {
		await gitOps.installGit(state, source, scope);
		return;
	}

	if (source.ref) {
		await ensureGitRef(state, targetDir, pinnedRefFetchArgs(source.ref), "FETCH_HEAD");
		return;
	}

	const target = await gitOps.getLocalGitUpdateTarget(state, targetDir);
	await ensureGitRef(state, targetDir, target.fetchArgs, target.ref);
}

export async function refreshTemporaryGitSource(
	state: PackageManagerState,
	source: GitSource,
	sourceStr: string,
	installedPath: string,
): Promise<void> {
	if (isOfflineModeEnabled()) {
		return;
	}
	try {
		// A ref can name a moving branch, so refresh refs too. Skip the network call only when the
		// ref is a commit hash that is already checked out.
		if (source.ref && /^[0-9a-f]{7,64}$/i.test(source.ref)) {
			const head = await commandOps.runCommandCapture("git", ["rev-parse", "HEAD"], {
				cwd: installedPath,
				timeoutMs: NETWORK_TIMEOUT_MS,
			});
			if (head.trim().toLowerCase().startsWith(source.ref.toLowerCase())) {
				return;
			}
		}
		await withProgress(state, "pull", sourceStr, `Refreshing ${sourceStr}...`, async () => {
			await gitOps.updateGit(state, source, "temporary");
		});
	} catch {
		// Keep cached temporary checkout if refresh fails.
	}
}

export async function removeGit(state: PackageManagerState, source: GitSource, scope: SourceScope): Promise<void> {
	const targetDir = getGitInstallPath(state, source, scope);
	rmSync(targetDir, { recursive: true, force: true });
	rmSync(getGitUpdateMarkerPath(targetDir), { force: true });
	pruneEmptyGitParents(targetDir, getGitInstallRoot(state, scope));
}

export const gitOps = {
	getGitHead,
	getRemoteGitHead,
	getLocalGitUpdateTarget,
	gitHasAvailableUpdate,
	installGit,
	updateGit,
	refreshTemporaryGitSource,
	removeGit,
};
