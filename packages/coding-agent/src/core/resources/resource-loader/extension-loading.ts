import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME } from "../../../config.ts";
import { resolvePath } from "../../../fs/paths.ts";
import { stripBom } from "../../../text/bom.ts";
import { loadExtensionFromFactory, loadExtensionsCached } from "../../extensions/loader.ts";
import type { Extension, ExtensionRuntime, InlineExtension, LoadExtensionsResult } from "../../extensions/types.ts";
import type { PackageInstallFailure, PathMetadata } from "../package-manager/types.ts";
import { BUILTIN_PATH_PREFIX, getResourcePathKey, isSyntheticPath } from "../source-info.ts";
import { mergePaths } from "./source-resolution.ts";
import type { BuiltinExtension, ResourceLoaderState } from "./types.ts";

const HOST_PROVIDED_EXTENSION_PACKAGES = new Set([
	"@nycode/agent-core",
	"@nycode/ai",
	"@nycode/coding-agent",
	"@nycode/tui",
	"@sinclair/typebox",
	"typebox",
]);

export function collectExtensionPackageWarnings(
	extensionPaths: string[],
	metadataByPath: Map<string, PathMetadata>,
): Array<{ path: string; warning: string }> {
	const warnings: Array<{ path: string; warning: string }> = [];
	const packageRoots = new Set(
		extensionPaths
			.map((extensionPath) => metadataByPath.get(extensionPath)?.packageRoot)
			.filter((packageRoot): packageRoot is string => packageRoot !== undefined),
	);
	for (const packageRoot of packageRoots) {
		const packageJsonPath = join(packageRoot, "package.json");
		if (!existsSync(packageJsonPath)) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8")));
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			warnings.push({
				path: packageJsonPath,
				warning: `Could not read or parse package.json: ${message}`,
			});
			continue;
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			continue;
		}
		const manifest = parsed as { dependencies?: unknown };
		if (
			typeof manifest.dependencies !== "object" ||
			manifest.dependencies === null ||
			Array.isArray(manifest.dependencies)
		) {
			continue;
		}
		const hostDependencies = Object.keys(manifest.dependencies)
			.filter((name) => HOST_PROVIDED_EXTENSION_PACKAGES.has(name))
			.sort();
		if (hostDependencies.length === 0) continue;
		warnings.push({
			path: packageJsonPath,
			warning: `Host-provided extension packages must be declared in peerDependencies with a "*" range, not dependencies: ${hostDependencies.join(", ")}. Installed copies can bypass the extension loader and create duplicate runtime modules.`,
		});
	}
	return warnings;
}

/** Describe a package that was skipped because it could not be installed, including how to drop it. */
function describePackageInstallFailure(failure: PackageInstallFailure): string {
	const hint =
		failure.scope === "temporary"
			? "Check the source and try again."
			: `Run "${APP_NAME} remove ${failure.source}${failure.scope === "project" ? " --local" : ""}" to remove it from settings.json.`;
	return `failed to install (${failure.message}). ${hint}`;
}

/** One-line startup warning for a package that could not be installed. */
export function formatPackageInstallWarning(failure: PackageInstallFailure): string {
	return `Extension package "${failure.source}": ${describePackageInstallFailure(failure)}`;
}

export function collectPackageInstallWarnings(
	...failures: Array<PackageInstallFailure[] | undefined>
): Array<{ path: string; warning: string }> {
	return failures.flatMap((entries) =>
		(entries ?? []).map((failure) => ({ path: failure.source, warning: describePackageInstallFailure(failure) })),
	);
}

export function mergeExtensionWarnings(
	result: LoadExtensionsResult,
	warnings: Array<{ path: string; warning: string }>,
): void {
	result.warnings = [
		...new Map([...(result.warnings ?? []), ...warnings].map((warning) => [warning.path, warning])).values(),
	];
}

/** Built-in extensions supply the code of `builtin:<name>` extension paths (see `InlineExtension`). */
export function isBuiltinExtension(input: InlineExtension): input is BuiltinExtension {
	return typeof input !== "function" && input.builtin === true;
}

/**
 * Leave out replaceable extensions (see `InlineExtension`) that share a tool, command, or flag name
 * with another extension. For example, a third-party MCP extension that registers `/mcp` replaces
 * the built-in MCP extension instead of both connecting the same servers.
 */
function omitReplacedExtensions(
	extensions: Extension[],
	warnings?: Array<{ path: string; warning: string }>,
): Extension[] {
	const names = (extension: Extension) => [
		...[...extension.tools.keys()].map((name) => `tool:${name}`),
		...[...extension.commands.keys()].map((name) => `command:${name}`),
		...[...extension.flags.keys()].map((name) => `flag:${name}`),
	];
	const taken = new Map(
		extensions
			.filter((extension) => !extension.replaceable)
			.flatMap((extension) => names(extension).map((name) => [name, extension] as const)),
	);
	return extensions.filter((extension) => {
		if (!extension.replaceable) return true;
		const replacement = names(extension)
			.map((name) => ({ name, extension: taken.get(name) }))
			.find((value): value is { name: string; extension: Extension } => value.extension !== undefined);
		if (!replacement) return true;
		if (extension.path.startsWith(BUILTIN_PATH_PREFIX)) {
			const builtinName = extension.path.slice(BUILTIN_PATH_PREFIX.length);
			const [kind = "", rawName = ""] = replacement.name.split(":", 2);
			const registeredName = kind === "command" ? `/${rawName}` : kind === "flag" ? `--${rawName}` : rawName;
			warnings?.push({
				path: extension.path,
				warning: `Extension ${replacement.extension.path} registers ${kind} \`${registeredName}\`, so built-in extension \`${builtinName}\` was not loaded. To use \`${builtinName}\`, run \`nycode config\` and make sure it is enabled under Built-in extensions, then disable or remove the existing extension. We recommend only having one or the other loaded at a time.`,
			});
		}
		return false;
	});
}

function getExtensionPathKey(cwd: string, path: string): string {
	const resolved = isSyntheticPath(path) ? path : resolvePath(path, cwd, { normalizeUnicodeSpaces: true });
	return getResourcePathKey(resolved);
}

function detectExtensionConflicts(extensions: Extension[]): Array<{ path: string; message: string }> {
	const conflicts: Array<{ path: string; message: string }> = [];
	const toolOwners = new Map<string, string>();
	const flagOwners = new Map<string, string>();

	for (const ext of extensions) {
		for (const toolName of ext.tools.keys()) {
			const existingOwner = toolOwners.get(toolName);
			if (existingOwner && existingOwner !== ext.path) {
				conflicts.push({
					path: ext.path,
					message: `Tool "${toolName}" conflicts with ${existingOwner}`,
				});
			} else {
				toolOwners.set(toolName, ext.path);
			}
		}

		for (const flagName of ext.flags.keys()) {
			const existingOwner = flagOwners.get(flagName);
			if (existingOwner && existingOwner !== ext.path) {
				conflicts.push({
					path: ext.path,
					message: `Flag "--${flagName}" conflicts with ${existingOwner}`,
				});
			} else {
				flagOwners.set(flagName, ext.path);
			}
		}
	}

	return conflicts;
}

async function loadExtensionFactories(
	state: ResourceLoaderState,
	runtime: ExtensionRuntime,
): Promise<{
	extensions: Extension[];
	errors: Array<{ path: string; error: string }>;
}> {
	const extensions: Extension[] = [];
	const errors: Array<{ path: string; error: string }> = [];

	for (const [index, input] of state.extensionFactories.entries()) {
		const isNamed = typeof input !== "function";
		const factory = isNamed ? input.factory : input;
		const extensionPath = `<inline:${isNamed ? input.name : index + 1}>`;
		try {
			const extension = await loadExtensionFromFactory(factory, state.cwd, state.eventBus, runtime, extensionPath);
			extension.hidden = isNamed && input.hidden === true;
			extension.replaceable = isNamed && input.replaceable === true;
			extensions.push(extension);
		} catch (error) {
			const message = error instanceof Error ? error.message : "failed to load extension";
			errors.push({ path: extensionPath, error: message });
		}
	}

	return { extensions, errors };
}

/** Load extension paths: files from disk and `builtin:<name>` paths from the built-in extensions. */
async function loadExtensionPaths(
	state: ResourceLoaderState,
	paths: string[],
	runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
	const isBuiltinPath = (path: string) => path.startsWith(BUILTIN_PATH_PREFIX);
	const result = await loadExtensionsCached(
		paths.filter((path) => !isBuiltinPath(path)),
		state.cwd,
		state.eventBus,
		runtime,
	);
	for (const path of paths.filter(isBuiltinPath)) {
		const builtin = state.builtinExtensions.get(path.slice(BUILTIN_PATH_PREFIX.length));
		if (!builtin) {
			result.errors.push({ path, error: `Unknown built-in extension: ${path}` });
			continue;
		}
		try {
			const extension = await loadExtensionFromFactory(
				builtin.factory,
				state.cwd,
				state.eventBus,
				result.runtime,
				path,
			);
			extension.hidden = true;
			extension.replaceable = builtin.replaceable === true;
			result.extensions.push(extension);
		} catch (error) {
			result.errors.push({ path, error: error instanceof Error ? error.message : "failed to load extension" });
		}
	}
	return result;
}

export async function loadCurrentExtensionSet(
	state: ResourceLoaderState,
	options: { includeInlineFactories: boolean },
): Promise<LoadExtensionsResult> {
	const resolvedPaths = await state.packageManager.resolve();
	const cliExtensionPaths = await state.packageManager.resolveExtensionSources(state.additionalExtensionPaths, {
		temporary: true,
	});
	const enabledExtensions = resolvedPaths.extensions.filter((r) => r.enabled).map((r) => r.path);
	const cliEnabledExtensions = cliExtensionPaths.extensions.filter((r) => r.enabled).map((r) => r.path);
	// Built-in extensions wait for the final pass: project settings can disable them, and a loaded
	// extension cannot be unloaded.
	const extensionPaths = (
		state.noExtensions ? cliEnabledExtensions : mergePaths(state.cwd, cliEnabledExtensions, enabledExtensions)
	).filter((path) => !path.startsWith(BUILTIN_PATH_PREFIX));
	const metadataByPath = new Map(
		[...resolvedPaths.extensions, ...cliExtensionPaths.extensions].map((resource) => [
			resource.path,
			resource.metadata,
		]),
	);
	const packageWarnings = collectExtensionPackageWarnings(extensionPaths, metadataByPath);
	const installWarnings = collectPackageInstallWarnings(
		resolvedPaths.installFailures,
		cliExtensionPaths.installFailures,
	);
	const extensionsResult = await loadExtensionsCached(extensionPaths, state.cwd, state.eventBus);
	mergeExtensionWarnings(extensionsResult, [...installWarnings, ...packageWarnings]);
	if (!options.includeInlineFactories) {
		return extensionsResult;
	}

	const inlineExtensions = await loadExtensionFactories(state, extensionsResult.runtime);
	extensionsResult.extensions.push(...inlineExtensions.extensions);
	extensionsResult.errors.push(...inlineExtensions.errors);
	const replacementWarnings: Array<{ path: string; warning: string }> = [];
	extensionsResult.extensions = omitReplacedExtensions(extensionsResult.extensions, replacementWarnings);
	mergeExtensionWarnings(extensionsResult, replacementWarnings);
	return extensionsResult;
}

export async function loadFinalExtensionSet(
	state: ResourceLoaderState,
	extensionPaths: string[],
	preTrustExtensions: LoadExtensionsResult | undefined,
): Promise<LoadExtensionsResult> {
	// Without a pre-trust pass nothing is preloaded, and inline extensions load here.
	const preloaded = preTrustExtensions?.extensions ?? [];
	const preloadedByPath = new Map(
		preloaded
			.filter((extension) => !extension.path.startsWith("<inline:"))
			.map((extension) => [getResourcePathKey(extension.resolvedPath), extension]),
	);
	const failedPreloadPaths = new Set(
		(preTrustExtensions?.errors ?? []).map((error) => getExtensionPathKey(state.cwd, error.path)),
	);
	const remainingPaths = extensionPaths.filter((path) => {
		const pathKey = getExtensionPathKey(state.cwd, path);
		return !preloadedByPath.has(pathKey) && !failedPreloadPaths.has(pathKey);
	});
	const remainingExtensions = await loadExtensionPaths(state, remainingPaths, preTrustExtensions?.runtime);
	const loadedByPath = new Map(preloadedByPath);
	for (const extension of remainingExtensions.extensions) {
		loadedByPath.set(getResourcePathKey(extension.resolvedPath), extension);
	}

	const inlineExtensions = preTrustExtensions
		? { extensions: preloaded.filter((extension) => extension.path.startsWith("<inline:")), errors: [] }
		: await loadExtensionFactories(state, remainingExtensions.runtime);
	const orderedExtensions = extensionPaths
		.map((path) => loadedByPath.get(getExtensionPathKey(state.cwd, path)))
		.filter((extension): extension is Extension => extension !== undefined);
	orderedExtensions.push(...inlineExtensions.extensions);

	const replacementWarnings: Array<{ path: string; warning: string }> = [];
	const extensionsResult: LoadExtensionsResult = {
		extensions: omitReplacedExtensions(orderedExtensions, replacementWarnings),
		errors: [...(preTrustExtensions?.errors ?? []), ...remainingExtensions.errors, ...inlineExtensions.errors],
		warnings: [...(preTrustExtensions?.warnings ?? []), ...(remainingExtensions.warnings ?? [])],
		runtime: remainingExtensions.runtime,
	};
	mergeExtensionWarnings(extensionsResult, replacementWarnings);
	// Detect extension conflicts (tools, commands, flags with same names from different extensions)
	// Keep all extensions loaded. Conflicts are reported as diagnostics, and precedence is handled by load order.
	const conflicts = detectExtensionConflicts(extensionsResult.extensions);
	for (const conflict of conflicts) {
		extensionsResult.errors.push({ path: conflict.path, error: conflict.message });
	}
	return extensionsResult;
}
