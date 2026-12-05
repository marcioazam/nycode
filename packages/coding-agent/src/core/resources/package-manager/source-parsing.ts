import { relative } from "node:path";
import { valid, validRange } from "semver";
import { getPathComparisonKey, isLocalPath } from "../../../fs/paths.ts";
import { parseGitUrl } from "../../../git/git-url.ts";
import type { PackageSource } from "../../settings/settings-manager.ts";
import {
	getBaseDirForScope,
	type PackageManagerState,
	type ParsedSource,
	resolvePackagePath,
	resolvePathFromBase,
	type SourceScope,
} from "./types.ts";

function extractGitUrlUserinfo(rawUrl: string): string | undefined {
	const trimmed = rawUrl.trim();
	const url = trimmed.startsWith("git:") ? trimmed.slice(4).trim() : trimmed;
	const schemeIndex = url.indexOf("://");
	if (schemeIndex !== -1) {
		const rest = url.slice(schemeIndex + 3);
		const pathStart = rest.search(/[/?#]/);
		const authority = pathStart === -1 ? rest : rest.slice(0, pathStart);
		const atIndex = authority.lastIndexOf("@");
		return atIndex === -1 ? undefined : authority.slice(0, atIndex);
	}
	const slashIndex = url.indexOf("/");
	const head = slashIndex === -1 ? url : url.slice(0, slashIndex);
	const atIndex = head.indexOf("@");
	if (atIndex === -1) return undefined;
	const colonBeforeAt = head.lastIndexOf(":", atIndex);
	if (colonBeforeAt === 1 && /^[A-Za-z]:[\\/]/.test(url)) return undefined;
	if (colonBeforeAt !== -1 && slashIndex === -1) return undefined;
	return head.slice(0, atIndex);
}

/** Reject `\` (raw or percent-encoded) in Git URL userinfo before `@` to prevent URL parser host confusion. */
export function assertSafeGitUrlUserinfo(rawUrl: string): void {
	const userinfo = extractGitUrlUserinfo(rawUrl);
	if (userinfo === undefined) return;
	let decoded = userinfo;
	try {
		decoded = decodeURIComponent(userinfo);
	} catch {
		// Malformed percent-encoding is still checked on the raw userinfo and in `refuseGitOperand`.
	}
	if (userinfo.includes("\\") || decoded.includes("\\")) {
		throw new Error(`Refusing git URL with backslash in userinfo: ${rawUrl}`);
	}
}

function isGitLikeUrlWithUserinfo(source: string): boolean {
	const trimmed = source.trim();
	if (!isLocalPath(trimmed) || /^(?:git\+)?(?:https?|ssh|git):\/\//i.test(trimmed)) {
		return true;
	}
	// Bare SCP-like URLs (`user\foo@host:org/repo`) where `@` precedes `:` and is not a relative/Windows path.
	return /^[^/\\@:.][^/@:]*@[A-Za-z0-9.-]+:[^\\/]/.test(trimmed);
}

/** Git reads a leading `-` as an option, and `--upload-pack` or `ext::` runs a command. */
export function refuseGitOperand(value: string): void {
	assertSafeGitUrlUserinfo(value);
	let decoded: string;
	try {
		decoded = decodeURIComponent(value);
	} catch {
		throw new Error("Refusing a git operand that is not valid percent-encoding");
	}
	for (const candidate of [value, decoded]) {
		const lower = candidate.toLowerCase();
		if (candidate.startsWith("-") || lower.includes("upload-pack") || lower.includes("ext::")) {
			throw new Error("Refusing a git operand that selects an option or the ext:: transport");
		}
	}
}

/** npm, pnpm, and bun treat a leading `-` as a CLI option rather than a package specifier. */
export function refuseNpmOptionOperand(value: string): void {
	const trimmed = value.trim();
	if (!trimmed || trimmed.startsWith("-")) {
		throw new Error(`Refusing npm package specifier that selects an option: ${value}`);
	}
}

export function isExactNpmVersion(version: string | undefined): boolean {
	return valid(version ?? "") !== null;
}

export function getNpmVersionRange(version: string | undefined): string | undefined {
	return version ? (validRange(version) ?? undefined) : undefined;
}

export function parseNpmSpec(spec: string): { name: string; version?: string } {
	// A regex with nested quantifiers over `/` and `@` is polynomial on a long `?/` string.
	const slash = spec.startsWith("@") ? spec.indexOf("/") : -1;
	const versionAt = spec.lastIndexOf("@");
	if (versionAt <= (slash === -1 ? 0 : slash) || versionAt === spec.length - 1) return { name: spec };
	return { name: spec.slice(0, versionAt), version: spec.slice(versionAt + 1) };
}

export function parseSource(source: string): ParsedSource {
	if (source.startsWith("npm:")) {
		const spec = source.slice("npm:".length).trim();
		const { name, version } = parseNpmSpec(spec);
		const range = getNpmVersionRange(version);
		return {
			type: "npm",
			spec,
			name,
			...(version !== undefined ? { version } : {}),
			...(range !== undefined ? { range } : {}),
			pinned: isExactNpmVersion(version),
		};
	}

	if (isGitLikeUrlWithUserinfo(source)) {
		assertSafeGitUrlUserinfo(source);
	}

	if (isLocalPath(source)) {
		return { type: "local", path: source };
	}

	const gitParsed = parseGitUrl(source);
	if (gitParsed) {
		return gitParsed;
	}

	return { type: "local", path: source };
}

export function getPackageSourceString(pkg: PackageSource): string {
	return typeof pkg === "string" ? pkg : pkg.source;
}

/**
 * Get a unique identity for a package, ignoring version/ref.
 * Used to detect when the same package is in both global and project settings.
 * For git packages, uses normalized host/path to ensure SSH and HTTPS URLs
 * for the same repository are treated as identical.
 */
export function getPackageIdentity(state: PackageManagerState, source: string, scope?: SourceScope): string {
	const parsed = parseSource(source);
	if (parsed.type === "npm") {
		return `npm:${parsed.name}`;
	}
	if (parsed.type === "git") {
		// Use host/path for identity to normalize SSH and HTTPS
		return `git:${parsed.host}/${parsed.path}`;
	}
	if (scope) {
		const baseDir = getBaseDirForScope(state, scope);
		return `local:${getPathComparisonKey(resolvePathFromBase(parsed.path, baseDir))}`;
	}
	return `local:${getPathComparisonKey(resolvePackagePath(state, parsed.path))}`;
}

export function getSourceMatchKeyForInput(state: PackageManagerState, source: string): string {
	const parsed = parseSource(source);
	if (parsed.type === "npm") {
		return `npm:${parsed.name}`;
	}
	if (parsed.type === "git") {
		return `git:${parsed.host}/${parsed.path}`;
	}
	return `local:${getPathComparisonKey(resolvePackagePath(state, parsed.path))}`;
}

export function getSourceMatchKeyForSettings(state: PackageManagerState, source: string, scope: SourceScope): string {
	const parsed = parseSource(source);
	if (parsed.type === "npm") {
		return `npm:${parsed.name}`;
	}
	if (parsed.type === "git") {
		return `git:${parsed.host}/${parsed.path}`;
	}
	const baseDir = getBaseDirForScope(state, scope);
	return `local:${getPathComparisonKey(resolvePathFromBase(parsed.path, baseDir))}`;
}

export function packageSourcesMatch(
	state: PackageManagerState,
	existing: PackageSource,
	inputSource: string,
	scope: SourceScope,
): boolean {
	const left = getSourceMatchKeyForSettings(state, getPackageSourceString(existing), scope);
	const right = getSourceMatchKeyForInput(state, inputSource);
	return left === right;
}

export function normalizePackageSourceForSettings(
	state: PackageManagerState,
	source: string,
	scope: SourceScope,
): string {
	const parsed = parseSource(source);
	if (parsed.type !== "local") {
		return source;
	}
	const baseDir = getBaseDirForScope(state, scope);
	const resolved = resolvePackagePath(state, parsed.path);
	const rel = relative(baseDir, resolved);
	return rel || ".";
}

/**
 * Dedupe packages: if same package identity appears in both global and project,
 * keep only the project one (project wins). A project entry with autoload=false
 * is a delta over the global entry, so both are kept (delta first).
 */
export function dedupePackages(
	state: PackageManagerState,
	packages: Array<{ pkg: PackageSource; scope: SourceScope }>,
): Array<{ pkg: PackageSource; scope: SourceScope }> {
	const result: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
	const seen = new Map<string, number>();
	for (const entry of packages) {
		const identity = getPackageIdentity(state, getPackageSourceString(entry.pkg), entry.scope);
		const index = seen.get(identity);
		if (index === undefined) {
			seen.set(identity, result.length);
			result.push(entry);
			continue;
		}
		const existing = result[index];
		if (existing?.scope === "project" && entry.scope === "user") {
			if (typeof existing.pkg === "object" && existing.pkg.autoload === false) result.push(entry);
		} else if (entry.scope === "project") {
			result[index] = entry;
		}
	}
	return result;
}

export function findSuggestedConfiguredSource(source: string, configuredPackages: PackageSource[]): string | undefined {
	const trimmedSource = source.trim();
	const suggestions = new Set<string>();

	for (const pkg of configuredPackages) {
		const sourceStr = getPackageSourceString(pkg);
		const parsed = parseSource(sourceStr);
		if (parsed.type === "npm") {
			if (trimmedSource === parsed.name || trimmedSource === parsed.spec) {
				suggestions.add(sourceStr);
			}
			continue;
		}
		if (parsed.type === "git") {
			const shorthand = `${parsed.host}/${parsed.path}`;
			const shorthandWithRef = parsed.ref ? `${shorthand}@${parsed.ref}` : undefined;
			if (trimmedSource === shorthand || (shorthandWithRef && trimmedSource === shorthandWithRef)) {
				suggestions.add(sourceStr);
			}
		}
	}

	return suggestions.values().next().value;
}

export function buildNoMatchingPackageMessage(source: string, configuredPackages: PackageSource[]): string {
	const suggestion = findSuggestedConfiguredSource(source, configuredPackages);
	if (!suggestion) {
		return `No matching package found for ${source}`;
	}
	return `No matching package found for ${source}. Did you mean ${suggestion}?`;
}
