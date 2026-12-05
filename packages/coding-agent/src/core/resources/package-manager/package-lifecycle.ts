import { existsSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import { isOfflineModeEnabled } from "../../../management-http/offline-mode.ts";
import type { PackageSource } from "../../settings/settings-manager.ts";
import { RESOURCE_TYPES } from "../discovery/file-discovery.ts";
import {
	applyAutoloadDisabledPatterns,
	getOverridePatterns,
	isEnabledByOverrides,
} from "../discovery/pattern-matching.ts";
import { BUILTIN_PATH_PREFIX } from "../source-info.ts";
import { GIT_UPDATE_CONCURRENCY, runWithConcurrency, UPDATE_CHECK_CONCURRENCY } from "./command-runner.ts";
import { gitOps } from "./git-operations.ts";
import { getInstalledNpmVersion, getNpmInstallPath, npmOps } from "./npm-operations.ts";
import {
	addAutoDiscoveredResources,
	addResource,
	getTargetMap,
	resolutionOps,
	resolveLocalEntries,
	toResolvedPaths,
} from "./resource-resolution.ts";
import {
	buildNoMatchingPackageMessage,
	dedupePackages,
	getPackageIdentity,
	getPackageSourceString,
	normalizePackageSourceForSettings,
	packageSourcesMatch,
	parseSource,
} from "./source-parsing.ts";
import {
	assertProjectTrustedForScope,
	type ConfiguredPackage,
	type ConfiguredUpdateSource,
	createAccumulator,
	emitProgress,
	type GitUpdateTarget,
	getBaseDirForScope,
	getGitInstallPath,
	getManagedNpmInstallPath,
	type InstalledSourceScope,
	type MissingSourceAction,
	type NpmUpdateTarget,
	type PackageManagerState,
	type PackageUpdate,
	type ResolvedPaths,
	resolvePackagePath,
	resolvePathFromBase,
	type SourceScope,
	type UpdatedPackage,
	withProgress,
} from "./types.ts";

export function addSourceToSettings(
	state: PackageManagerState,
	source: string,
	options?: { local?: boolean },
): boolean {
	const scope: SourceScope = options?.local ? "project" : "user";
	const currentSettings =
		scope === "project" ? state.settingsManager.getProjectSettings() : state.settingsManager.getGlobalSettings();
	const currentPackages = currentSettings.packages ?? [];
	const normalizedSource = normalizePackageSourceForSettings(state, source, scope);
	const matchIndex = currentPackages.findIndex((existing) => packageSourcesMatch(state, existing, source, scope));
	if (matchIndex !== -1) {
		const existing = currentPackages[matchIndex];
		if (existing !== undefined) {
			if (getPackageSourceString(existing) === normalizedSource) {
				return false;
			}
			const nextPackages = [...currentPackages];
			nextPackages[matchIndex] =
				typeof existing === "string" ? normalizedSource : { ...existing, source: normalizedSource };
			if (scope === "project") {
				state.settingsManager.setProjectPackages(nextPackages);
			} else {
				state.settingsManager.setPackages(nextPackages);
			}
			return true;
		}
	}
	const nextPackages = [...currentPackages, normalizedSource];
	if (scope === "project") {
		state.settingsManager.setProjectPackages(nextPackages);
	} else {
		state.settingsManager.setPackages(nextPackages);
	}
	return true;
}

export function removeSourceFromSettings(
	state: PackageManagerState,
	source: string,
	options?: { local?: boolean },
): boolean {
	const scope: SourceScope = options?.local ? "project" : "user";
	const currentSettings =
		scope === "project" ? state.settingsManager.getProjectSettings() : state.settingsManager.getGlobalSettings();
	const currentPackages = currentSettings.packages ?? [];
	const nextPackages = currentPackages.filter((existing) => !packageSourcesMatch(state, existing, source, scope));
	const changed = nextPackages.length !== currentPackages.length;
	if (!changed) {
		return false;
	}
	if (scope === "project") {
		state.settingsManager.setProjectPackages(nextPackages);
	} else {
		state.settingsManager.setPackages(nextPackages);
	}
	return true;
}

export function getInstalledPath(
	state: PackageManagerState,
	source: string,
	scope: "user" | "project",
): string | undefined {
	const parsed = parseSource(source);
	if (parsed.type === "npm") {
		const path = getNpmInstallPath(state, parsed, scope);
		return existsSync(path) ? path : undefined;
	}
	if (parsed.type === "git") {
		const path = getGitInstallPath(state, parsed, scope);
		return existsSync(path) ? path : undefined;
	}
	const baseDir = getBaseDirForScope(state, scope);
	const path = resolvePathFromBase(parsed.path, baseDir);
	return existsSync(path) ? path : undefined;
}

export async function resolveResources(
	state: PackageManagerState,
	onMissing?: (source: string) => Promise<MissingSourceAction>,
): Promise<ResolvedPaths> {
	const accumulator = createAccumulator();
	const globalSettings = state.settingsManager.getGlobalSettings();
	const projectSettings = state.settingsManager.getProjectSettings();

	// Collect all packages with scope (project first so cwd resources win collisions)
	const allPackages: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
	for (const pkg of projectSettings.packages ?? []) {
		allPackages.push({ pkg, scope: "project" });
	}
	for (const pkg of globalSettings.packages ?? []) {
		allPackages.push({ pkg, scope: "user" });
	}

	// Dedupe: project scope wins over global for same package identity
	const packageSources = dedupePackages(state, allPackages);
	const installFailures = await resolutionOps.resolvePackageSources(state, packageSources, accumulator, onMissing);

	const globalBaseDir = state.agentDir;
	const projectBaseDir = join(state.cwd, CONFIG_DIR_NAME);

	for (const resourceType of RESOURCE_TYPES) {
		const target = getTargetMap(accumulator, resourceType);
		const globalEntries = globalSettings[resourceType] ?? [];
		const projectEntries = projectSettings[resourceType] ?? [];
		resolveLocalEntries(
			projectEntries,
			resourceType,
			target,
			{
				source: "local",
				scope: "project",
				origin: "top-level",
			},
			projectBaseDir,
		);
		resolveLocalEntries(
			globalEntries,
			resourceType,
			target,
			{
				source: "local",
				scope: "user",
				origin: "top-level",
			},
			globalBaseDir,
		);
	}

	addAutoDiscoveredResources(state, accumulator, globalSettings, projectSettings, globalBaseDir, projectBaseDir);

	// Built-in extensions are enabled unless the user `extensions` setting excludes them, for example
	// with `-builtin:mcp`. A matching `+`, `-`, or `!` entry in the project setting overrides that.
	// An opt-in built-in is the reverse: off until a plain or `+` entry turns it on.
	for (const name of state.builtinExtensions) {
		const path = `${BUILTIN_PATH_PREFIX}${name}`;
		const optIn = state.optInBuiltinExtensions.has(name);
		const projectEntries = projectSettings.extensions ?? [];
		const globalEntries = globalSettings.extensions ?? [];
		const projectEnabled = applyAutoloadDisabledPatterns(
			[path],
			optIn ? projectEntries : getOverridePatterns(projectEntries),
			projectBaseDir,
		).get(path);
		const globalEnabled = isEnabledByOverrides(path, globalEntries, globalBaseDir);
		addResource(
			accumulator.extensions,
			path,
			{ source: "builtin", scope: projectEnabled === undefined ? "user" : "project", origin: "top-level" },
			projectEnabled ?? (globalEnabled && (!optIn || globalEntries.some((e) => e === path || e === `+${path}`))),
		);
	}

	return { ...toResolvedPaths(accumulator), installFailures };
}

export async function resolveExtensionSources(
	state: PackageManagerState,
	sources: string[],
	options?: { local?: boolean; temporary?: boolean },
): Promise<ResolvedPaths> {
	const accumulator = createAccumulator();
	const scope: SourceScope = options?.temporary ? "temporary" : options?.local ? "project" : "user";
	// `-e builtin:<name>` loads a built-in extension; the resource loader reports unknown names.
	for (const source of sources.filter((source) => source.startsWith(BUILTIN_PATH_PREFIX))) {
		addResource(accumulator.extensions, source, { source: "builtin", scope, origin: "top-level" }, true);
	}
	const packageSources: Array<{ pkg: PackageSource; scope: SourceScope }> = sources
		.filter((source) => !source.startsWith(BUILTIN_PATH_PREFIX))
		.map((source) => ({ pkg: source, scope }));
	const installFailures = await resolutionOps.resolvePackageSources(state, packageSources, accumulator);
	return { ...toResolvedPaths(accumulator), installFailures };
}

export function listConfiguredPackages(state: PackageManagerState): ConfiguredPackage[] {
	const globalSettings = state.settingsManager.getGlobalSettings();
	const projectSettings = state.settingsManager.getProjectSettings();
	const configuredPackages: ConfiguredPackage[] = [];

	for (const pkg of globalSettings.packages ?? []) {
		const source = typeof pkg === "string" ? pkg : pkg.source;
		const installedPath = getInstalledPath(state, source, "user");
		configuredPackages.push({
			source,
			scope: "user",
			filtered: typeof pkg === "object",
			...(installedPath !== undefined ? { installedPath } : {}),
		});
	}

	for (const pkg of projectSettings.packages ?? []) {
		const source = typeof pkg === "string" ? pkg : pkg.source;
		const installedPath = getInstalledPath(state, source, "project");
		configuredPackages.push({
			source,
			scope: "project",
			filtered: typeof pkg === "object",
			...(installedPath !== undefined ? { installedPath } : {}),
		});
	}

	return configuredPackages;
}

export async function installPackage(
	state: PackageManagerState,
	source: string,
	options?: { local?: boolean; allowScripts?: boolean },
): Promise<void> {
	const parsed = parseSource(source);
	const scope: SourceScope = options?.local ? "project" : "user";
	assertProjectTrustedForScope(state, scope);
	if ((parsed.type === "npm" || parsed.type === "git") && isOfflineModeEnabled()) {
		throw new Error(`Cannot install ${source} while offline mode is enabled`);
	}
	await withProgress(state, "install", source, `Installing ${source}...`, async () => {
		if (parsed.type === "npm") {
			await npmOps.installNpm(state, parsed, scope, false, options?.allowScripts);
			return;
		}
		if (parsed.type === "git") {
			await gitOps.installGit(state, parsed, scope, options?.allowScripts);
			return;
		}
		const resolved = resolvePackagePath(state, parsed.path);
		if (!existsSync(resolved)) {
			throw new Error(`Path does not exist: ${resolved}`);
		}
	});
}

export async function removePackage(
	state: PackageManagerState,
	source: string,
	options?: { local?: boolean },
): Promise<void> {
	const parsed = parseSource(source);
	const scope: SourceScope = options?.local ? "project" : "user";
	assertProjectTrustedForScope(state, scope);
	await withProgress(state, "remove", source, `Removing ${source}...`, async () => {
		if (parsed.type === "npm") {
			await npmOps.uninstallNpm(state, parsed, scope);
			return;
		}
		if (parsed.type === "git") {
			await gitOps.removeGit(state, parsed, scope);
			return;
		}
	});
}

async function updateConfiguredSources(state: PackageManagerState, sources: ConfiguredUpdateSource[]): Promise<void> {
	if (isOfflineModeEnabled() || sources.length === 0) {
		return;
	}

	const npmCandidates: NpmUpdateTarget[] = [];
	const gitCandidates: GitUpdateTarget[] = [];

	for (const entry of sources) {
		const parsed = parseSource(entry.source);
		// Pinned npm versions are fixed. Pinned git refs are configured checkout targets,
		// so include them to reconcile an existing clone when the configured ref changes.
		if (parsed.type === "npm") {
			if (!parsed.pinned) {
				npmCandidates.push({ ...entry, parsed });
			}
		} else if (parsed.type === "git") {
			gitCandidates.push({ ...entry, parsed });
		}
	}

	const npmCheckTasks = npmCandidates.map((entry) => async () => {
		const check = await npmOps.shouldUpdateNpmSource(state, entry.parsed, entry.scope);
		const target: NpmUpdateTarget = {
			...entry,
			...(check.installedVersion !== undefined ? { installedVersion: check.installedVersion } : {}),
			...(check.targetVersion !== undefined ? { targetVersion: check.targetVersion } : {}),
		};
		return {
			entry: target,
			shouldUpdate: check.shouldUpdate,
		};
	});
	const npmCheckResults = await runWithConcurrency(npmCheckTasks, UPDATE_CHECK_CONCURRENCY);
	const userNpmUpdates: NpmUpdateTarget[] = [];
	const projectNpmUpdates: NpmUpdateTarget[] = [];
	const npmUpdates = npmCheckResults.filter((result) => result.shouldUpdate);
	for (const result of npmUpdates) {
		if (result.entry.scope === "user") {
			userNpmUpdates.push(result.entry);
		} else {
			projectNpmUpdates.push(result.entry);
		}
	}

	const tasks: Promise<void>[] = [];
	if (userNpmUpdates.length > 0) {
		tasks.push(npmOps.updateNpmBatch(state, userNpmUpdates, "user"));
	}
	if (projectNpmUpdates.length > 0) {
		tasks.push(npmOps.updateNpmBatch(state, projectNpmUpdates, "project"));
	}
	const gitUpdates: UpdatedPackage[] = [];
	if (gitCandidates.length > 0) {
		const gitTasks = gitCandidates.map(
			(entry) => async () =>
				withProgress(state, "update", entry.source, `Updating ${entry.source}...`, async () => {
					const targetDir = getGitInstallPath(state, entry.parsed, entry.scope);
					const from = await gitOps.getGitHead(targetDir);
					await gitOps.updateGit(state, entry.parsed, entry.scope);
					const to = await gitOps.getGitHead(targetDir);
					if (from !== to) {
						gitUpdates.push({
							source: entry.source,
							type: "git",
							scope: entry.scope,
							...(from !== undefined ? { from } : {}),
							...(to !== undefined ? { to } : {}),
						});
					}
				}),
		);
		tasks.push(runWithConcurrency(gitTasks, GIT_UPDATE_CONCURRENCY).then(() => {}));
	}

	await Promise.all(tasks);

	const updated: UpdatedPackage[] = [];
	for (const { entry } of npmUpdates) {
		const installedPath = getManagedNpmInstallPath(state, entry.parsed, entry.scope);
		const to = existsSync(installedPath) ? getInstalledNpmVersion(installedPath) : undefined;
		if (to !== entry.installedVersion) {
			updated.push({
				source: entry.source,
				type: "npm",
				scope: entry.scope,
				...(entry.installedVersion !== undefined ? { from: entry.installedVersion } : {}),
				...(to !== undefined ? { to } : {}),
			});
		}
	}
	// Keep git results in configured order, independent of completion order.
	for (const entry of gitCandidates) {
		const update = gitUpdates.find((u) => u.source === entry.source && u.scope === entry.scope);
		if (update) updated.push(update);
	}

	// Report each changed package, e.g. "npm:foo 1.2.0 -> 1.3.0".
	for (const pkg of updated) {
		const format = (value: string | undefined) =>
			value === undefined ? "(none)" : pkg.type === "git" ? value.slice(0, 7) : value;
		const scope = pkg.scope === "project" ? " (project)" : "";
		emitProgress(state, {
			type: "result",
			action: "update",
			source: pkg.source,
			message: `${pkg.source}${scope} ${format(pkg.from)} -> ${format(pkg.to)}`,
		});
	}
}

export async function updatePackages(state: PackageManagerState, source?: string): Promise<void> {
	const globalSettings = state.settingsManager.getGlobalSettings();
	const projectSettings = state.settingsManager.getProjectSettings();
	const identity = source ? getPackageIdentity(state, source) : undefined;
	let matched = false;
	const updateSources: ConfiguredUpdateSource[] = [];

	for (const pkg of globalSettings.packages ?? []) {
		const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
		if (identity && getPackageIdentity(state, sourceStr, "user") !== identity) continue;
		matched = true;
		updateSources.push({ source: sourceStr, scope: "user" });
	}
	for (const pkg of projectSettings.packages ?? []) {
		const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
		if (identity && getPackageIdentity(state, sourceStr, "project") !== identity) continue;
		matched = true;
		updateSources.push({ source: sourceStr, scope: "project" });
	}

	if (source && !matched) {
		throw new Error(
			buildNoMatchingPackageMessage(source, [
				...(globalSettings.packages ?? []),
				...(projectSettings.packages ?? []),
			]),
		);
	}

	await updateConfiguredSources(state, updateSources);
}

export async function checkForAvailableUpdates(state: PackageManagerState): Promise<PackageUpdate[]> {
	if (isOfflineModeEnabled()) {
		return [];
	}

	const globalSettings = state.settingsManager.getGlobalSettings();
	const projectSettings = state.settingsManager.getProjectSettings();
	const allPackages: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
	for (const pkg of projectSettings.packages ?? []) {
		allPackages.push({ pkg, scope: "project" });
	}
	for (const pkg of globalSettings.packages ?? []) {
		allPackages.push({ pkg, scope: "user" });
	}

	const packageSources = dedupePackages(state, allPackages);
	const checks = packageSources
		.filter((entry): entry is { pkg: PackageSource; scope: InstalledSourceScope } => entry.scope !== "temporary")
		.map((entry) => async (): Promise<PackageUpdate | undefined> => {
			const source = typeof entry.pkg === "string" ? entry.pkg : entry.pkg.source;
			const parsed = parseSource(source);
			if (parsed.type === "local" || parsed.pinned) {
				return undefined;
			}

			if (parsed.type === "npm") {
				const installedPath = getNpmInstallPath(state, parsed, entry.scope);
				if (!existsSync(installedPath)) {
					return undefined;
				}
				const hasUpdate = await npmOps.npmHasAvailableUpdate(state, parsed, installedPath);
				if (!hasUpdate) {
					return undefined;
				}
				return {
					source,
					displayName: parsed.name,
					type: "npm",
					scope: entry.scope,
				};
			}

			const installedPath = getGitInstallPath(state, parsed, entry.scope);
			if (!existsSync(installedPath)) {
				return undefined;
			}
			const hasUpdate = await gitOps.gitHasAvailableUpdate(installedPath);
			if (!hasUpdate) {
				return undefined;
			}
			return {
				source,
				displayName: `${parsed.host}/${parsed.path}`,
				type: "git",
				scope: entry.scope,
			};
		});

	const results = await runWithConcurrency(checks, UPDATE_CHECK_CONCURRENCY);
	return results.filter((result): result is PackageUpdate => result !== undefined);
}
