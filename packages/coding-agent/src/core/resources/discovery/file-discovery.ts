import { existsSync, globSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ignore from "ignore";
import { canonicalizePath, isPathWithin } from "../../../fs/paths.ts";
import { type NycodeManifest, readNycodeManifest } from "../nycode-manifest.ts";
import { addIgnoreRules, type IgnoreMatcher, toPosixPath } from "./ignore-rules.ts";

export type ResourceType = "extensions" | "skills" | "prompts" | "themes";

export const RESOURCE_TYPES: ResourceType[] = ["extensions", "skills", "prompts", "themes"];

export const FILE_PATTERNS: Record<ResourceType, RegExp> = {
	extensions: /\.(ts|js)$/,
	skills: /\.md$/,
	prompts: /\.md$/,
	themes: /\.json$/,
};

const MAX_DISCOVERY_DEPTH = 64;

function getCanonicalDirKey(dir: string): string {
	try {
		return realpathSync(dir);
	} catch {
		return resolve(dir);
	}
}

export function isPathInside(parent: string, child: string): boolean {
	const relativePath = relative(parent, child);
	return (
		relativePath !== "" && relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
	);
}

/** Check lexical and canonical containment so manifest entries and symlinks cannot escape `root`. */
export function isContainedInPackageRoot(root: string, candidate: string): boolean {
	const resolvedRoot = resolve(root);
	const resolvedCandidate = resolve(candidate);
	if (!isPathWithin(resolvedRoot, resolvedCandidate)) {
		return false;
	}
	const canonicalRoot = canonicalizePath(resolvedRoot);
	const canonicalCandidate = canonicalizePath(resolvedCandidate);
	return isPathWithin(canonicalRoot, canonicalCandidate);
}

/** Glob entries discover visible paths inside `root`; exact entries can target dot paths or in-package symlinks. */
export function expandPackageGlob(pattern: string, root: string): string[] {
	if (isAbsolute(pattern)) {
		return [];
	}
	const resolvedRoot = resolve(root);
	return globSync(pattern, { cwd: resolvedRoot })
		.map((match) => resolve(resolvedRoot, match))
		.filter((candidate) => {
			if (!isContainedInPackageRoot(resolvedRoot, candidate)) {
				return false;
			}
			const rel = relative(resolvedRoot, candidate);
			return rel === "" || rel.split(sep).every((segment) => !segment.startsWith("."));
		})
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function collectFiles(
	dir: string,
	filePattern: RegExp,
	skipNodeModules = true,
	ignoreMatcher?: IgnoreMatcher,
	rootDir?: string,
	visitedDirs?: Set<string>,
	depth = 0,
): string[] {
	const files: string[] = [];
	if (!existsSync(dir) || depth > MAX_DISCOVERY_DEPTH) return files;

	const visited = visitedDirs ?? new Set<string>();
	const canonicalDir = getCanonicalDirKey(dir);
	if (visited.has(canonicalDir)) return files;
	visited.add(canonicalDir);

	const root = rootDir ?? dir;
	const ig = ignoreMatcher ?? ignore();
	addIgnoreRules(ig, dir, root);

	try {
		const entries = readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (skipNodeModules && entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				try {
					const stats = statSync(fullPath);
					isDir = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			const ignorePath = isDir ? `${relPath}/` : relPath;
			if (ig.ignores(ignorePath)) continue;

			if (isDir) {
				files.push(...collectFiles(fullPath, filePattern, skipNodeModules, ig, root, visited, depth + 1));
			} else if (isFile && filePattern.test(entry.name)) {
				files.push(fullPath);
			}
		}
	} catch {
		// Ignore unreadable directories during package resource discovery
	}

	return files;
}

export type SkillDiscoveryMode = "nycode" | "agents";

export function collectSkillEntries(
	dir: string,
	mode: SkillDiscoveryMode,
	ignoreMatcher?: IgnoreMatcher,
	rootDir?: string,
	visitedDirs?: Set<string>,
	depth = 0,
): string[] {
	const entries: string[] = [];
	if (!existsSync(dir) || depth > MAX_DISCOVERY_DEPTH) return entries;

	const visited = visitedDirs ?? new Set<string>();
	const canonicalDir = getCanonicalDirKey(dir);
	if (visited.has(canonicalDir)) return entries;
	visited.add(canonicalDir);

	const root = rootDir ?? dir;
	const ig = ignoreMatcher ?? ignore();
	addIgnoreRules(ig, dir, root);

	try {
		const dirEntries = readdirSync(dir, { withFileTypes: true });

		for (const entry of dirEntries) {
			if (entry.name !== "SKILL.md") {
				continue;
			}

			const fullPath = join(dir, entry.name);
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					isFile = statSync(fullPath).isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			if (isFile && !ig.ignores(relPath)) {
				entries.push(fullPath);
				return entries;
			}
		}

		for (const entry of dirEntries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				try {
					const stats = statSync(fullPath);
					isDir = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			const shouldIncludeMarkdownFile =
				isFile &&
				entry.name.endsWith(".md") &&
				!ig.ignores(relPath) &&
				((mode === "nycode" && dir === root) || (mode === "agents" && dir !== root));
			if (shouldIncludeMarkdownFile) {
				entries.push(fullPath);
				continue;
			}

			if (!isDir) continue;
			if (ig.ignores(`${relPath}/`)) continue;

			entries.push(...collectSkillEntries(fullPath, mode, ig, root, visited, depth + 1));
		}
	} catch {
		// Ignore unreadable directories during skill discovery
	}

	return entries;
}

function findGitRepoRoot(startDir: string): string | null {
	let dir = resolve(startDir);
	while (true) {
		if (existsSync(join(dir, ".git"))) {
			return dir;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			return null;
		}
		dir = parent;
	}
}

export function collectAncestorAgentsSkillDirs(startDir: string): string[] {
	const skillDirs: string[] = [];
	const resolvedStartDir = resolve(startDir);
	const gitRepoRoot = findGitRepoRoot(resolvedStartDir);

	let dir = resolvedStartDir;
	while (true) {
		skillDirs.push(join(dir, ".agents", "skills"));
		if (gitRepoRoot && dir === gitRepoRoot) {
			break;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}

	return skillDirs;
}

function collectTopLevelFilesByExtension(dir: string, extension: ".md" | ".json"): string[] {
	const entries: string[] = [];
	if (!existsSync(dir)) return entries;

	const ig = ignore();
	addIgnoreRules(ig, dir, dir);

	try {
		const dirEntries = readdirSync(dir, { withFileTypes: true });
		for (const entry of dirEntries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					isFile = statSync(fullPath).isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(dir, fullPath));
			if (ig.ignores(relPath)) continue;

			if (isFile && entry.name.endsWith(extension)) {
				entries.push(fullPath);
			}
		}
	} catch {
		// Ignore unreadable directories during resource discovery
	}

	return entries;
}

export function collectAutoPromptEntries(dir: string): string[] {
	return collectTopLevelFilesByExtension(dir, ".md");
}

export function collectAutoThemeEntries(dir: string): string[] {
	return collectTopLevelFilesByExtension(dir, ".json");
}

export function resolveExtensionEntries(dir: string): string[] | null {
	const packageJsonPath = join(dir, "package.json");
	if (existsSync(packageJsonPath)) {
		const manifest = readNycodeManifest(packageJsonPath);
		if (manifest?.extensions?.length) {
			const entries: string[] = [];
			for (const extPath of manifest.extensions) {
				if (isAbsolute(extPath)) {
					continue;
				}
				const resolvedExtPath = resolve(dir, extPath);
				if (existsSync(resolvedExtPath) && isContainedInPackageRoot(dir, resolvedExtPath)) {
					entries.push(resolvedExtPath);
				}
			}
			if (entries.length > 0) {
				return entries;
			}
		}
	}

	const indexTs = join(dir, "index.ts");
	const indexJs = join(dir, "index.js");
	if (existsSync(indexTs)) {
		return [indexTs];
	}
	if (existsSync(indexJs)) {
		return [indexJs];
	}

	return null;
}

export function collectAutoExtensionEntries(dir: string): string[] {
	const entries: string[] = [];
	if (!existsSync(dir)) return entries;

	const rootEntries = resolveExtensionEntries(dir);
	if (rootEntries) {
		return rootEntries;
	}

	const ig = ignore();
	addIgnoreRules(ig, dir, dir);

	try {
		const dirEntries = readdirSync(dir, { withFileTypes: true });
		for (const entry of dirEntries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				try {
					const stats = statSync(fullPath);
					isDir = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(dir, fullPath));
			const ignorePath = isDir ? `${relPath}/` : relPath;
			if (ig.ignores(ignorePath)) continue;

			if (isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
				entries.push(fullPath);
			} else if (isDir) {
				const resolvedEntries = resolveExtensionEntries(fullPath);
				if (resolvedEntries) {
					entries.push(...resolvedEntries);
				}
			}
		}
	} catch {
		// Ignore unreadable directories during extension discovery
	}

	return entries;
}

/**
 * Collect resource files from a directory based on resource type.
 * Extensions use smart discovery (index.ts in subdirs), others use recursive collection.
 */
export function collectResourceFiles(dir: string, resourceType: ResourceType): string[] {
	if (resourceType === "skills") {
		return collectSkillEntries(dir, "nycode");
	}
	if (resourceType === "extensions") {
		return collectAutoExtensionEntries(dir);
	}
	return collectFiles(dir, FILE_PATTERNS[resourceType]);
}

// A `nycode` object counts as an explicit resource manifest only when it lists resources. Packages whose
// `nycode` object holds only metadata (changelogPath, gallery image/video) still use directory auto-discovery.
export function hasManifestResourceFields(manifest: NycodeManifest): boolean {
	return RESOURCE_TYPES.some((resourceType) => manifest[resourceType] !== undefined);
}

export function resolvePackageChangelogPath(packageRoot: string, manifest: NycodeManifest | null): string | undefined {
	const changelogPath = manifest?.changelogPath ?? "CHANGELOG.md";
	if (!changelogPath) return undefined;

	const resolvedPath = resolve(packageRoot, changelogPath);
	if (!existsSync(resolvedPath)) return undefined;

	const canonicalPackageRoot = canonicalizePath(packageRoot);
	const canonicalChangelogPath = canonicalizePath(resolvedPath);
	if (!isPathInside(canonicalPackageRoot, canonicalChangelogPath)) return undefined;

	try {
		return statSync(resolvedPath).isFile() ? resolvedPath : undefined;
	} catch {
		return undefined;
	}
}
