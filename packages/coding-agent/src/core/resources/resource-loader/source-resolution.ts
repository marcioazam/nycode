import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import { isPathWithin, resolvePath } from "../../../fs/paths.ts";
import type { Extension } from "../../extensions/types.ts";
import type { PathMetadata, ResolvedResource } from "../package-manager/types.ts";
import {
	createSourceInfo,
	getResourcePathKey,
	getSyntheticPathSource,
	isSyntheticPath,
	type SourceInfo,
} from "../source-info.ts";
import type { ResourceLoaderState } from "./types.ts";

export function resolveResourcePath(cwd: string, p: string): string {
	return isSyntheticPath(p) ? p : resolvePath(p, cwd, { trim: true });
}

export function mergePaths(cwd: string, primary: string[], additional: string[]): string[] {
	const merged: string[] = [];
	const seen = new Set<string>();

	for (const p of [...primary, ...additional]) {
		const resolved = resolveResourcePath(cwd, p);
		const pathKey = getResourcePathKey(resolved);
		if (seen.has(pathKey)) continue;
		seen.add(pathKey);
		merged.push(resolved);
	}

	return merged;
}

export function mapSkillPath(resource: ResolvedResource, metadataByPath: Map<string, PathMetadata>): string {
	if (resource.metadata.source !== "auto" && resource.metadata.origin !== "package") {
		return resource.path;
	}
	try {
		const stats = statSync(resource.path);
		if (!stats.isDirectory()) {
			return resource.path;
		}
	} catch {
		return resource.path;
	}
	const skillFile = join(resource.path, "SKILL.md");
	if (existsSync(skillFile)) {
		if (!metadataByPath.has(skillFile)) {
			metadataByPath.set(skillFile, resource.metadata);
		}
		return skillFile;
	}
	return resource.path;
}

export function normalizeExtensionPaths(
	cwd: string,
	entries: Array<{ path: string; metadata: PathMetadata }>,
): Array<{ path: string; metadata: PathMetadata }> {
	return entries.map((entry) => {
		const metadata = entry.metadata.baseDir
			? { ...entry.metadata, baseDir: resolveResourcePath(cwd, entry.metadata.baseDir) }
			: entry.metadata;
		return {
			path: resolveResourcePath(cwd, entry.path),
			metadata,
		};
	});
}

export function getDefaultSourceInfoForPath(cwd: string, agentDir: string, filePath: string): SourceInfo {
	const syntheticSource = getSyntheticPathSource(filePath);
	if (syntheticSource) {
		return {
			path: filePath,
			source: syntheticSource,
			scope: "temporary",
			origin: "top-level",
		};
	}

	const normalizedPath = resolve(filePath);
	const agentRoots = [
		join(agentDir, "skills"),
		join(agentDir, "prompts"),
		join(agentDir, "themes"),
		join(agentDir, "extensions"),
	];
	const projectRoots = [
		join(cwd, CONFIG_DIR_NAME, "skills"),
		join(cwd, CONFIG_DIR_NAME, "prompts"),
		join(cwd, CONFIG_DIR_NAME, "themes"),
		join(cwd, CONFIG_DIR_NAME, "extensions"),
	];

	for (const root of agentRoots) {
		if (isPathWithin(root, normalizedPath)) {
			return { path: filePath, source: "local", scope: "user", origin: "top-level", baseDir: root };
		}
	}

	for (const root of projectRoots) {
		if (isPathWithin(root, normalizedPath)) {
			return { path: filePath, source: "local", scope: "project", origin: "top-level", baseDir: root };
		}
	}

	let isDirectory = false;
	try {
		isDirectory = statSync(normalizedPath).isDirectory();
	} catch {
		isDirectory = false;
	}
	return {
		path: filePath,
		source: "local",
		scope: "temporary",
		origin: "top-level",
		baseDir: isDirectory ? normalizedPath : resolve(normalizedPath, ".."),
	};
}

export function findSourceInfoForPath(
	state: Pick<ResourceLoaderState, "cwd" | "agentDir">,
	resourcePath: string,
	extraSourceInfos?: Map<string, SourceInfo>,
	metadataByPath?: Map<string, PathMetadata>,
): SourceInfo | undefined {
	if (!resourcePath) {
		return undefined;
	}

	if (isSyntheticPath(resourcePath)) {
		return getDefaultSourceInfoForPath(state.cwd, state.agentDir, resourcePath);
	}

	const normalizedResourcePath = resolve(resourcePath);
	if (extraSourceInfos) {
		for (const [sourcePath, sourceInfo] of extraSourceInfos.entries()) {
			if (isPathWithin(sourcePath, normalizedResourcePath)) {
				return { ...sourceInfo, path: resourcePath };
			}
		}
	}

	if (metadataByPath) {
		const exact = metadataByPath.get(normalizedResourcePath) ?? metadataByPath.get(resourcePath);
		if (exact) {
			return createSourceInfo(resourcePath, exact);
		}

		for (const [sourcePath, metadata] of metadataByPath.entries()) {
			if (isPathWithin(sourcePath, normalizedResourcePath)) {
				return createSourceInfo(resourcePath, metadata);
			}
		}
	}

	return undefined;
}

export function applyExtensionSourceInfo(
	state: Pick<ResourceLoaderState, "cwd" | "agentDir">,
	extensions: Extension[],
	metadataByPath: Map<string, PathMetadata>,
): void {
	for (const extension of extensions) {
		extension.sourceInfo =
			findSourceInfoForPath(state, extension.path, undefined, metadataByPath) ??
			getDefaultSourceInfoForPath(state.cwd, state.agentDir, extension.path);
		for (const command of extension.commands.values()) {
			command.sourceInfo = extension.sourceInfo;
		}
		for (const tool of extension.tools.values()) {
			tool.sourceInfo = extension.sourceInfo;
		}
	}
}
