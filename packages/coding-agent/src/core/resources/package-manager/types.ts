import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import { resolvePath } from "../../../fs/paths.ts";
import type { GitSource } from "../../../git/git-url.ts";
import type { SettingsManager } from "../../settings/settings-manager.ts";

export type SourceScope = "user" | "project" | "temporary";

export type InstalledSourceScope = Exclude<SourceScope, "temporary">;

export interface PathMetadata {
	source: string;
	scope: SourceScope;
	origin: "package" | "top-level";
	baseDir?: string;
	changelogPath?: string;
	packageRoot?: string;
}

export interface ResolvedResource {
	path: string;
	enabled: boolean;
	metadata: PathMetadata;
}

export interface ResolvedPaths {
	extensions: ResolvedResource[];
	skills: ResolvedResource[];
	prompts: ResolvedResource[];
	themes: ResolvedResource[];
	/** Configured packages that were skipped because installing them failed. */
	installFailures?: PackageInstallFailure[];
}

/** A configured package that could not be installed while resolving resources. */
export interface PackageInstallFailure {
	source: string;
	scope: SourceScope;
	message: string;
}

export type MissingSourceAction = "install" | "skip" | "error";

export interface ProgressEvent {
	/**
	 * `start` is followed by exactly one `complete` or `error` for the same source.
	 * `progress` carries an intermediate message or warning.
	 * `result` reports an outcome outside that pairing, e.g. one changed package
	 * after update(): `npm:foo 1.2.0 -> 1.3.0`.
	 */
	type: "start" | "progress" | "complete" | "error" | "result";
	action: "install" | "remove" | "update" | "clone" | "pull";
	source: string;
	message?: string;
}

export type ProgressCallback = (event: ProgressEvent) => void;

export interface PackageUpdate {
	source: string;
	displayName: string;
	type: "npm" | "git";
	scope: InstalledSourceScope;
}

export interface ConfiguredPackage {
	source: string;
	scope: "user" | "project";
	filtered: boolean;
	installedPath?: string;
}

export interface PackageManager {
	resolve(onMissing?: (source: string) => Promise<MissingSourceAction>): Promise<ResolvedPaths>;
	install(source: string, options?: { local?: boolean; allowScripts?: boolean }): Promise<void>;
	installAndPersist(source: string, options?: { local?: boolean; allowScripts?: boolean }): Promise<void>;
	remove(source: string, options?: { local?: boolean }): Promise<void>;
	removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean>;
	update(source?: string): Promise<void>;
	listConfiguredPackages(): ConfiguredPackage[];
	resolveExtensionSources(
		sources: string[],
		options?: { local?: boolean; temporary?: boolean },
	): Promise<ResolvedPaths>;
	addSourceToSettings(source: string, options?: { local?: boolean }): boolean;
	removeSourceFromSettings(source: string, options?: { local?: boolean }): boolean;
	setProgressCallback(callback: ProgressCallback | undefined): void;
	getInstalledPath(source: string, scope: "user" | "project"): string | undefined;
}

/**
 * Where git and npm output goes while packages are installed, updated or refreshed.
 *
 * - `inherit`: the terminal, live (`nycode install`, `nycode update`).
 * - `capture`: nothing is written to the terminal and git and ssh never prompt, for hosts that draw on it
 *   (the interactive TUI). A failure carries the end of the output.
 */
export type PackageCommandOutput = "inherit" | "capture";

export interface PackageManagerOptions {
	cwd: string;
	agentDir: string;
	settingsManager: SettingsManager;
	/** Default `inherit`. */
	commandOutput?: PackageCommandOutput;
	/** Names of built-in extensions, resolved as `builtin:<name>` extension resources. */
	builtinExtensions?: string[];
	/** Names in `builtinExtensions` that load only when the `extensions` setting or `-e` turns them on. */
	optInBuiltinExtensions?: string[];
}

export type NpmSource = {
	type: "npm";
	spec: string;
	name: string;
	version?: string;
	range?: string;
	pinned: boolean;
};

export type LocalSource = {
	type: "local";
	path: string;
};

export type ParsedSource = NpmSource | GitSource | LocalSource;

export interface ConfiguredUpdateSource {
	source: string;
	scope: InstalledSourceScope;
}

export interface NpmUpdateTarget extends ConfiguredUpdateSource {
	parsed: NpmSource;
	/** Version installed before the update, if any. */
	installedVersion?: string;
	/** Newer version reported by the registry, if the lookup succeeded. */
	targetVersion?: string;
}

export interface GitUpdateTarget extends ConfiguredUpdateSource {
	parsed: GitSource;
}

/** A configured package whose installed npm version or git commit changed during update(). */
export interface UpdatedPackage extends ConfiguredUpdateSource {
	type: "npm" | "git";
	/** npm version or git commit before the update; undefined if it was not installed. */
	from?: string;
	/** npm version or git commit after the update. */
	to?: string;
}

export interface ResourceAccumulator {
	extensions: Map<string, { metadata: PathMetadata; enabled: boolean }>;
	skills: Map<string, { metadata: PathMetadata; enabled: boolean }>;
	prompts: Map<string, { metadata: PathMetadata; enabled: boolean }>;
	themes: Map<string, { metadata: PathMetadata; enabled: boolean }>;
}

export interface PackageFilter {
	autoload?: boolean;
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
}

export interface NpmCommand {
	command: string;
	args: string[];
}

export interface LocalGitUpdateTarget {
	ref: string;
	head: string;
	fetchArgs: string[];
}

export interface PackageManagerState {
	cwd: string;
	agentDir: string;
	settingsManager: SettingsManager;
	builtinExtensions: string[];
	optInBuiltinExtensions: Set<string>;
	globalNpmRoot: string | undefined;
	globalNpmRootCommandKey: string | undefined;
	progressCallback: ProgressCallback | undefined;
	commandOutput: PackageCommandOutput;
}

export function createPackageManagerState(options: PackageManagerOptions): PackageManagerState {
	return {
		cwd: resolvePath(options.cwd),
		agentDir: resolvePath(options.agentDir),
		settingsManager: options.settingsManager,
		builtinExtensions: options.builtinExtensions ?? [],
		optInBuiltinExtensions: new Set(options.optInBuiltinExtensions),
		globalNpmRoot: undefined,
		globalNpmRootCommandKey: undefined,
		progressCallback: undefined,
		commandOutput: options.commandOutput ?? "inherit",
	};
}

export function createAccumulator(): ResourceAccumulator {
	return {
		extensions: new Map(),
		skills: new Map(),
		prompts: new Map(),
		themes: new Map(),
	};
}

export function getHomeDir(): string {
	return process.env.HOME || homedir();
}

export function getExtensionTempFolder(agentDir: string): string {
	const tempFolder = join(agentDir, "tmp", "extensions");
	mkdirSync(tempFolder, { recursive: true, mode: 0o700 });
	chmodSync(tempFolder, 0o700);
	return tempFolder;
}

export function assertProjectTrustedForScope(state: PackageManagerState, scope: SourceScope): void {
	if (scope === "project" && !state.settingsManager.isProjectTrusted()) {
		throw new Error("Project is not trusted; refusing to access project package storage");
	}
}

export function emitProgress(state: PackageManagerState, event: ProgressEvent): void {
	state.progressCallback?.(event);
}

export async function withProgress(
	state: PackageManagerState,
	action: ProgressEvent["action"],
	source: string,
	message: string,
	operation: () => Promise<void>,
): Promise<void> {
	emitProgress(state, { type: "start", action, source, message });
	try {
		await operation();
		emitProgress(state, { type: "complete", action, source });
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error);
		emitProgress(state, { type: "error", action, source, message: errorMessage });
		throw error;
	}
}

export function getBaseDirForScope(state: PackageManagerState, scope: SourceScope): string {
	if (scope === "project") {
		assertProjectTrustedForScope(state, scope);
		return join(state.cwd, CONFIG_DIR_NAME);
	}
	if (scope === "user") {
		return state.agentDir;
	}
	return state.cwd;
}

export function resolvePackagePath(state: PackageManagerState, input: string): string {
	return resolvePath(input, state.cwd, { homeDir: getHomeDir(), trim: true });
}

export function resolvePathFromBase(input: string, baseDir: string): string {
	return resolvePath(input, baseDir, { homeDir: getHomeDir(), trim: true });
}

export function resolveManagedPath(root: string, ...parts: string[]): string {
	const resolvedRoot = resolve(root);
	const resolvedPath = resolve(resolvedRoot, ...parts);
	if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
		throw new Error(`Refusing to use path outside package install root: ${resolvedPath}`);
	}
	return resolvedPath;
}

/** Resolve an npm package directory strictly inside `nodeModulesRoot` so crafted names cannot escape. */
export function resolveManagedNpmPackagePath(nodeModulesRoot: string, packageName: string): string {
	const resolvedRoot = resolve(nodeModulesRoot);
	if (!packageName || isAbsolute(packageName)) {
		throw new Error(`Refusing to use path outside package install root: ${packageName}`);
	}
	const resolvedPath = resolve(resolvedRoot, packageName);
	if (resolvedPath === resolvedRoot || !resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
		throw new Error(`Refusing to use path outside package install root: ${resolvedPath}`);
	}
	return resolvedPath;
}

export function getTemporaryDir(state: PackageManagerState, prefix: string, suffix?: string, ref?: string): string {
	const root = resolveManagedPath(getExtensionTempFolder(state.agentDir), prefix);
	const hash = createHash("sha256")
		.update(`${prefix}-${suffix ?? ""}${ref ? `@${ref}` : ""}`)
		.digest("hex")
		.slice(0, 8);
	return resolveManagedPath(root, hash, suffix ?? "");
}

export function getNpmInstallRoot(state: PackageManagerState, scope: SourceScope, temporary: boolean): string {
	if (temporary) {
		return getTemporaryDir(state, "npm");
	}
	if (scope === "project") {
		assertProjectTrustedForScope(state, scope);
		return join(state.cwd, CONFIG_DIR_NAME, "npm");
	}
	return join(state.agentDir, "npm");
}

export function getGitInstallRoot(state: PackageManagerState, scope: SourceScope): string | undefined {
	if (scope === "temporary") {
		return undefined;
	}
	if (scope === "project") {
		assertProjectTrustedForScope(state, scope);
		return join(state.cwd, CONFIG_DIR_NAME, "git");
	}
	return join(state.agentDir, "git");
}

export function getManagedNpmInstallPath(state: PackageManagerState, source: NpmSource, scope: SourceScope): string {
	const installRoot = getNpmInstallRoot(state, scope, scope === "temporary");
	return resolveManagedNpmPackagePath(join(installRoot, "node_modules"), source.name);
}

export function getGitInstallPath(state: PackageManagerState, source: GitSource, scope: SourceScope): string {
	if (scope === "temporary") {
		// Include the ref in the hash so each pinned ref gets its own checkout.
		return getTemporaryDir(state, `git-${source.host}`, source.path, source.ref);
	}
	const installRoot = getGitInstallRoot(state, scope);
	if (!installRoot) {
		throw new Error("Missing git install root");
	}
	return resolveManagedPath(installRoot, source.host, source.path);
}

/**
 * Compute a numeric precedence rank for a resource based on its metadata.
 * Lower rank = higher precedence. Used to sort resolved resources so that
 * name-collision resolution ("first wins") produces the correct outcome.
 *
 * Precedence (highest to lowest):
 *   0  project + settings entry (source: "local", scope: "project")
 *   1  project + auto-discovered (source: "auto", scope: "project")
 *   2  user + settings entry (source: "local", scope: "user")
 *   3  user + auto-discovered (source: "auto", scope: "user")
 *   4  package resource (origin: "package")
 *   5  built-in extension (source: "builtin")
 */
export function resourcePrecedenceRank(m: PathMetadata): number {
	// Built-in extensions load after file and package extensions, whichever scope enables them.
	if (m.source === "builtin") return 5;
	if (m.origin === "package") return 4;
	const scopeBase = m.scope === "project" ? 0 : 2;
	return scopeBase + (m.source === "local" ? 0 : 1);
}
