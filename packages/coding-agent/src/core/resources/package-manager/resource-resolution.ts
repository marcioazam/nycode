import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathsEqual } from "../../../fs/paths.ts";
import { isOfflineModeEnabled } from "../../../management-http/offline-mode.ts";
import type { PackageSource, SettingsManager } from "../../settings/settings-manager.ts";
import {
	collectAncestorAgentsSkillDirs,
	collectAutoExtensionEntries,
	collectAutoPromptEntries,
	collectAutoThemeEntries,
	collectResourceFiles,
	collectSkillEntries,
	expandPackageGlob,
	hasManifestResourceFields,
	isContainedInPackageRoot,
	RESOURCE_TYPES,
	type ResourceType,
	resolvePackageChangelogPath,
} from "../discovery/file-discovery.ts";
import {
	applyAutoloadDisabledPatterns,
	applyPatterns,
	hasGlobPattern,
	isEnabledByOverrides,
	isOverridePattern,
	splitPatterns,
} from "../discovery/pattern-matching.ts";
import { readNycodeManifest } from "../nycode-manifest.ts";
import { getResourcePathKey } from "../source-info.ts";
import { gitOps } from "./git-operations.ts";
import { getNpmInstallPath, installedNpmMatchesConfiguredVersion, npmOps } from "./npm-operations.ts";
import { getPackageIdentity, getPackageSourceString, parseSource } from "./source-parsing.ts";
import {
	getBaseDirForScope,
	getGitInstallPath,
	getHomeDir,
	type LocalSource,
	type MissingSourceAction,
	type PackageFilter,
	type PackageInstallFailure,
	type PackageManagerState,
	type ParsedSource,
	type PathMetadata,
	type ResolvedPaths,
	type ResolvedResource,
	type ResourceAccumulator,
	resolvePathFromBase,
	resourcePrecedenceRank,
	type SourceScope,
	withProgress,
} from "./types.ts";

export function getTargetMap(
	accumulator: ResourceAccumulator,
	resourceType: ResourceType,
): Map<string, { metadata: PathMetadata; enabled: boolean }> {
	switch (resourceType) {
		case "extensions":
			return accumulator.extensions;
		case "skills":
			return accumulator.skills;
		case "prompts":
			return accumulator.prompts;
		case "themes":
			return accumulator.themes;
	}
}

export function addResource(
	map: Map<string, { metadata: PathMetadata; enabled: boolean }>,
	path: string,
	metadata: PathMetadata,
	enabled: boolean,
): void {
	if (!path) return;
	if (!map.has(path)) {
		map.set(path, { metadata, enabled });
	}
}

export function collectFilesFromPaths(paths: string[], resourceType: ResourceType): string[] {
	const files: string[] = [];
	for (const p of paths) {
		if (!existsSync(p)) continue;

		try {
			const stats = statSync(p);
			if (stats.isFile()) {
				files.push(p);
			} else if (stats.isDirectory()) {
				files.push(...collectResourceFiles(p, resourceType));
			}
		} catch {
			// Ignore unreadable paths during resource collection
		}
	}
	return files;
}

/** Collect files declared by a package manifest while enforcing package-root containment (U01-RES-001). */
export function collectFilesFromManifestEntries(entries: string[], root: string, resourceType: ResourceType): string[] {
	const sourceEntries = entries.filter((entry) => !isOverridePattern(entry));
	const resolved = sourceEntries.flatMap((entry) => {
		if (isAbsolute(entry)) {
			return [];
		}
		if (!hasGlobPattern(entry)) {
			const candidate = resolve(root, entry);
			return isContainedInPackageRoot(root, candidate) ? [candidate] : [];
		}
		return expandPackageGlob(entry, root);
	});
	return collectFilesFromPaths(resolved, resourceType).filter((file) => isContainedInPackageRoot(root, file));
}

export function addManifestEntries(
	entries: string[] | undefined,
	root: string,
	resourceType: ResourceType,
	target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
	metadata: PathMetadata,
): void {
	if (!entries) return;

	const allFiles = collectFilesFromManifestEntries(entries, root, resourceType);
	const patterns = entries.filter(isOverridePattern);
	const enabledPaths = applyPatterns(allFiles, patterns, root);

	for (const f of allFiles) {
		if (enabledPaths.has(f)) {
			addResource(target, f, metadata, true);
		}
	}
}

/**
 * Collect all files from a package for a resource type, applying manifest patterns.
 * Returns { allFiles, enabledByManifest } where enabledByManifest is the set of files
 * that pass the manifest's own patterns.
 */
export function collectManifestFiles(
	packageRoot: string,
	resourceType: ResourceType,
): { allFiles: string[]; enabledByManifest: Set<string> } {
	const manifest = readNycodeManifest(join(packageRoot, "package.json"));
	const entries = manifest?.[resourceType];
	if (entries && entries.length > 0) {
		const allFiles = collectFilesFromManifestEntries(entries, packageRoot, resourceType);
		const manifestPatterns = entries.filter(isOverridePattern);
		const enabledByManifest =
			manifestPatterns.length > 0 ? applyPatterns(allFiles, manifestPatterns, packageRoot) : new Set(allFiles);
		return { allFiles: Array.from(enabledByManifest), enabledByManifest };
	}

	const conventionDir = join(packageRoot, resourceType);
	if (!existsSync(conventionDir)) {
		return { allFiles: [], enabledByManifest: new Set() };
	}
	const allFiles = collectResourceFiles(conventionDir, resourceType);
	return { allFiles, enabledByManifest: new Set(allFiles) };
}

export function collectDefaultResources(
	packageRoot: string,
	resourceType: ResourceType,
	target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
	metadata: PathMetadata,
): void {
	const manifest = readNycodeManifest(join(packageRoot, "package.json"));
	const entries = manifest?.[resourceType];
	if (entries) {
		addManifestEntries(entries, packageRoot, resourceType, target, metadata);
		return;
	}
	const dir = join(packageRoot, resourceType);
	if (existsSync(dir)) {
		const files = collectResourceFiles(dir, resourceType);
		for (const f of files) {
			addResource(target, f, metadata, true);
		}
	}
}

export function applyPackageFilter(
	packageRoot: string,
	userPatterns: string[],
	resourceType: ResourceType,
	target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
	metadata: PathMetadata,
): void {
	const { allFiles } = collectManifestFiles(packageRoot, resourceType);

	if (userPatterns.length === 0) {
		// Empty array explicitly disables all resources of this type
		for (const f of allFiles) {
			addResource(target, f, metadata, false);
		}
		return;
	}

	const enabledByUser = applyPatterns(allFiles, userPatterns, packageRoot);
	for (const f of allFiles) {
		addResource(target, f, metadata, enabledByUser.has(f));
	}
}

export function applyPackageDeltaFilter(
	packageRoot: string,
	userPatterns: string[],
	resourceType: ResourceType,
	target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
	metadata: PathMetadata,
): void {
	if (userPatterns.length === 0) {
		return;
	}

	const { allFiles } = collectManifestFiles(packageRoot, resourceType);
	const enabledByUser = applyAutoloadDisabledPatterns(allFiles, userPatterns, packageRoot);
	for (const [filePath, enabled] of enabledByUser) {
		addResource(target, filePath, metadata, enabled);
	}
}

export function collectPackageResources(
	packageRoot: string,
	accumulator: ResourceAccumulator,
	filter: PackageFilter | undefined,
	metadata: PathMetadata,
): boolean {
	const manifest = readNycodeManifest(join(packageRoot, "package.json"));
	const changelogPath = resolvePackageChangelogPath(packageRoot, manifest);
	if (changelogPath) {
		metadata.changelogPath = changelogPath;
	} else {
		delete metadata.changelogPath;
	}

	if (filter) {
		for (const resourceType of RESOURCE_TYPES) {
			const patterns = filter[resourceType];
			const target = getTargetMap(accumulator, resourceType);
			if (filter.autoload === false) {
				applyPackageDeltaFilter(packageRoot, patterns ?? [], resourceType, target, metadata);
			} else if (patterns !== undefined) {
				applyPackageFilter(packageRoot, patterns, resourceType, target, metadata);
			} else {
				collectDefaultResources(packageRoot, resourceType, target, metadata);
			}
		}
		return true;
	}

	if (manifest && hasManifestResourceFields(manifest)) {
		for (const resourceType of RESOURCE_TYPES) {
			const entries = manifest[resourceType];
			addManifestEntries(entries, packageRoot, resourceType, getTargetMap(accumulator, resourceType), metadata);
		}
		return true;
	}

	let hasAnyDir = false;
	for (const resourceType of RESOURCE_TYPES) {
		const dir = join(packageRoot, resourceType);
		if (existsSync(dir)) {
			const files = collectResourceFiles(dir, resourceType);
			for (const f of files) {
				addResource(getTargetMap(accumulator, resourceType), f, metadata, true);
			}
			hasAnyDir = true;
		}
	}
	return hasAnyDir;
}

export function resolveLocalEntries(
	entries: string[],
	resourceType: ResourceType,
	target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
	metadata: PathMetadata,
	baseDir: string,
): void {
	if (entries.length === 0) return;

	const { plain, patterns } = splitPatterns(entries);
	const resolvedPlain = plain.map((p) => resolvePathFromBase(p, baseDir));
	const allFiles = collectFilesFromPaths(resolvedPlain, resourceType);
	const enabledPaths = applyPatterns(allFiles, patterns, baseDir);

	for (const f of allFiles) {
		addResource(target, f, metadata, enabledPaths.has(f));
	}
}

export function addAutoDiscoveredResources(
	state: PackageManagerState,
	accumulator: ResourceAccumulator,
	globalSettings: ReturnType<SettingsManager["getGlobalSettings"]>,
	projectSettings: ReturnType<SettingsManager["getProjectSettings"]>,
	globalBaseDir: string,
	projectBaseDir: string,
): void {
	const userMetadata: PathMetadata = {
		source: "auto",
		scope: "user",
		origin: "top-level",
		baseDir: globalBaseDir,
	};
	const projectMetadata: PathMetadata = {
		source: "auto",
		scope: "project",
		origin: "top-level",
		baseDir: projectBaseDir,
	};

	const userOverrides = {
		extensions: globalSettings.extensions ?? [],
		skills: globalSettings.skills ?? [],
		prompts: globalSettings.prompts ?? [],
		themes: globalSettings.themes ?? [],
	};
	const projectOverrides = {
		extensions: projectSettings.extensions ?? [],
		skills: projectSettings.skills ?? [],
		prompts: projectSettings.prompts ?? [],
		themes: projectSettings.themes ?? [],
	};

	const userDirs = {
		extensions: join(globalBaseDir, "extensions"),
		skills: join(globalBaseDir, "skills"),
		prompts: join(globalBaseDir, "prompts"),
		themes: join(globalBaseDir, "themes"),
	};
	const projectDirs = {
		extensions: join(projectBaseDir, "extensions"),
		skills: join(projectBaseDir, "skills"),
		prompts: join(projectBaseDir, "prompts"),
		themes: join(projectBaseDir, "themes"),
	};
	// D-62: the home directory's .agents/skills belongs to other tools; Nycode's user skills live in the agent dir.
	const userAgentsSkillsDir = join(getHomeDir(), ".agents", "skills");
	const projectTrusted = state.settingsManager.isProjectTrusted();
	const projectAgentsSkillDirs = projectTrusted
		? collectAncestorAgentsSkillDirs(state.cwd).filter((dir) => !pathsEqual(dir, userAgentsSkillsDir))
		: [];

	const addResources = (
		resourceType: ResourceType,
		paths: string[],
		metadata: PathMetadata,
		overrides: string[],
		baseDir: string,
	) => {
		const target = getTargetMap(accumulator, resourceType);
		for (const path of paths) {
			const enabled = isEnabledByOverrides(path, overrides, baseDir);
			addResource(target, path, metadata, enabled);
		}
	};

	if (projectTrusted) {
		addResources(
			"extensions",
			collectAutoExtensionEntries(projectDirs.extensions),
			projectMetadata,
			projectOverrides.extensions,
			projectBaseDir,
		);
		addResources(
			"skills",
			collectSkillEntries(projectDirs.skills, "nycode"),
			projectMetadata,
			projectOverrides.skills,
			projectBaseDir,
		);
	}

	for (const agentsSkillsDir of projectAgentsSkillDirs) {
		const agentsBaseDir = dirname(agentsSkillsDir);
		const agentsMetadata: PathMetadata = {
			...projectMetadata,
			baseDir: agentsBaseDir,
		};
		addResources(
			"skills",
			collectSkillEntries(agentsSkillsDir, "agents"),
			agentsMetadata,
			projectOverrides.skills,
			agentsBaseDir,
		);
	}

	if (projectTrusted) {
		addResources(
			"prompts",
			collectAutoPromptEntries(projectDirs.prompts),
			projectMetadata,
			projectOverrides.prompts,
			projectBaseDir,
		);
		addResources(
			"themes",
			collectAutoThemeEntries(projectDirs.themes),
			projectMetadata,
			projectOverrides.themes,
			projectBaseDir,
		);
	}

	addResources(
		"extensions",
		collectAutoExtensionEntries(userDirs.extensions),
		userMetadata,
		userOverrides.extensions,
		globalBaseDir,
	);
	addResources(
		"skills",
		collectSkillEntries(userDirs.skills, "nycode"),
		userMetadata,
		userOverrides.skills,
		globalBaseDir,
	);
	addResources(
		"prompts",
		collectAutoPromptEntries(userDirs.prompts),
		userMetadata,
		userOverrides.prompts,
		globalBaseDir,
	);
	addResources("themes", collectAutoThemeEntries(userDirs.themes), userMetadata, userOverrides.themes, globalBaseDir);
}

export function findAutoloadDeltaBase(
	state: PackageManagerState,
	pkg: PackageSource,
	scope: SourceScope,
	sources: Array<{ pkg: PackageSource; scope: SourceScope }>,
): { source: string; scope: SourceScope } | undefined {
	if (scope !== "project" || typeof pkg !== "object" || pkg.autoload !== false) return undefined;
	const identity = getPackageIdentity(state, pkg.source, scope);
	const userEntry = sources.find(
		(entry) =>
			entry.scope === "user" && getPackageIdentity(state, getPackageSourceString(entry.pkg), "user") === identity,
	);
	return userEntry ? { source: getPackageSourceString(userEntry.pkg), scope: "user" } : undefined;
}

export function resolveLocalExtensionSource(
	source: LocalSource,
	accumulator: ResourceAccumulator,
	filter: PackageFilter | undefined,
	metadata: PathMetadata,
	baseDir: string,
): void {
	const resolved = resolvePathFromBase(source.path, baseDir);
	if (!existsSync(resolved)) {
		return;
	}

	try {
		const stats = statSync(resolved);
		if (stats.isFile()) {
			metadata.baseDir = dirname(resolved);
			addResource(accumulator.extensions, resolved, metadata, true);
			return;
		}
		if (stats.isDirectory()) {
			metadata.baseDir = resolved;
			metadata.packageRoot = resolved;
			const resources = collectPackageResources(resolved, accumulator, filter, metadata);
			if (!resources) {
				addResource(accumulator.extensions, resolved, metadata, true);
			}
		}
	} catch {
		return;
	}
}

export async function installParsedSource(
	state: PackageManagerState,
	parsed: ParsedSource,
	scope: SourceScope,
): Promise<void> {
	if (parsed.type === "npm") {
		await npmOps.installNpm(state, parsed, scope, scope === "temporary");
		return;
	}
	if (parsed.type === "git") {
		await gitOps.installGit(state, parsed, scope);
		return;
	}
}

export async function resolvePackageSources(
	state: PackageManagerState,
	sources: Array<{ pkg: PackageSource; scope: SourceScope }>,
	accumulator: ResourceAccumulator,
	onMissing?: (source: string) => Promise<MissingSourceAction>,
): Promise<PackageInstallFailure[]> {
	const installFailures: PackageInstallFailure[] = [];
	for (const { pkg, scope } of sources) {
		const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
		const filter = typeof pkg === "object" ? pkg : undefined;
		const deltaBase = findAutoloadDeltaBase(state, pkg, scope, sources);
		const resolvedSource = deltaBase?.source ?? sourceStr;
		const resolvedScope = deltaBase?.scope ?? scope;
		const parsed = parseSource(resolvedSource);
		const metadata: PathMetadata = { source: sourceStr, scope, origin: "package" };

		if (parsed.type === "local") {
			const baseDir = getBaseDirForScope(state, resolvedScope);
			resolveLocalExtensionSource(parsed, accumulator, filter, metadata, baseDir);
			continue;
		}

		const installMissing = async (): Promise<boolean> => {
			if (isOfflineModeEnabled()) return false;
			if (onMissing) {
				const action = await onMissing(resolvedSource);
				if (action === "skip") return false;
				if (action === "error") throw new Error(`Missing source: ${resolvedSource}`);
			}
			// A source that cannot be installed (no network, missing package, failing git prepare step)
			// must not abort startup. Skip its resources, like offline mode does, and report the failure.
			try {
				await withProgress(state, "install", resolvedSource, `Installing ${resolvedSource}...`, () =>
					resolutionOps.installParsedSource(state, parsed, resolvedScope),
				);
				return true;
			} catch (error) {
				installFailures.push({
					source: resolvedSource,
					scope: resolvedScope,
					message: error instanceof Error ? error.message : String(error),
				});
				return false;
			}
		};

		if (parsed.type === "npm") {
			let installedPath = getNpmInstallPath(state, parsed, resolvedScope);
			const needsInstall =
				!existsSync(installedPath) || !(await installedNpmMatchesConfiguredVersion(parsed, installedPath));
			if (
				!needsInstall &&
				resolvedScope === "temporary" &&
				!parsed.pinned &&
				(await npmOps.npmHasAvailableUpdate(state, parsed, installedPath))
			) {
				// Temporary (-e) sources have no `nycode update` path, so refresh unpinned ones on load like
				// temporary git sources. Like `nycode update`, install `name@latest` for unversioned specs because a bare
				// `npm install name` keeps the range already saved in the temporary package.json.
				const spec = parsed.version ? parsed.spec : `${parsed.name}@latest`;
				try {
					await npmOps.installNpm(state, { ...parsed, spec }, resolvedScope, true);
				} catch {
					// Keep the cached install if the refresh fails.
				}
			}
			if (needsInstall) {
				const installed = await installMissing();
				if (!installed) continue;
				installedPath = getNpmInstallPath(state, parsed, resolvedScope);
			}
			metadata.baseDir = installedPath;
			metadata.packageRoot = installedPath;
			collectPackageResources(installedPath, accumulator, filter, metadata);
			continue;
		}

		if (parsed.type === "git") {
			const installedPath = getGitInstallPath(state, parsed, resolvedScope);
			if (!existsSync(installedPath)) {
				const installed = await installMissing();
				if (!installed) continue;
			} else if (resolvedScope === "temporary" && !isOfflineModeEnabled()) {
				await gitOps.refreshTemporaryGitSource(state, parsed, resolvedSource, installedPath);
			}
			metadata.baseDir = installedPath;
			metadata.packageRoot = installedPath;
			collectPackageResources(installedPath, accumulator, filter, metadata);
		}
	}
	return installFailures;
}

export function toResolvedPaths(accumulator: ResourceAccumulator): ResolvedPaths {
	const mapToResolved = (entries: Map<string, { metadata: PathMetadata; enabled: boolean }>): ResolvedResource[] => {
		const resolved = Array.from(entries.entries()).map(([path, { metadata, enabled }]) => ({
			path,
			enabled,
			metadata,
		}));
		resolved.sort((a, b) => resourcePrecedenceRank(a.metadata) - resourcePrecedenceRank(b.metadata));

		const seen = new Set<string>();
		return resolved.filter((entry) => {
			const pathKey = getResourcePathKey(entry.path);
			if (seen.has(pathKey)) return false;
			seen.add(pathKey);
			return true;
		});
	};

	return {
		extensions: mapToResolved(accumulator.extensions),
		skills: mapToResolved(accumulator.skills),
		prompts: mapToResolved(accumulator.prompts),
		themes: mapToResolved(accumulator.themes),
	};
}

export const resolutionOps = {
	installParsedSource,
	resolvePackageSources,
};
