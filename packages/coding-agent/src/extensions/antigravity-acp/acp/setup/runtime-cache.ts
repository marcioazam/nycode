// On-disk state of the managed runtime: its root directory and the cached signed manifest and registry entries.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWriteFileSync } from "../../../../fs/atomic-write.ts";

import {
	compareRuntimeVersions,
	parseTrustedRuntimeManifest,
	type RuntimeReleaseAsset,
	type TrustedRuntimeManifest,
} from "./runtime-manifest.ts";

export interface RegistryEntry {
	archive: string;
	cmd?: string;
	args?: string[];
}

export interface OfficialRegistryRelease {
	version: string;
	entry: RegistryEntry;
}

export interface ResolvedRuntimeRelease extends RuntimeReleaseAsset {
	version: string;
	platform: string;
}

export interface CachedManifest {
	checkedAt: number;
	manifest: TrustedRuntimeManifest;
}

export interface CachedOfficialRelease {
	checkedAt: number;
	release: OfficialRegistryRelease;
}

export function readCachedManifest(): CachedManifest | undefined {
	try {
		const file = manifestCachePath();
		if (fs.statSync(file).size > 512 * 1024) return undefined;
		const value = JSON.parse(fs.readFileSync(file, "utf8")) as {
			checkedAt?: unknown;
			manifest?: unknown;
		};
		if (typeof value.checkedAt !== "number" || typeof value.manifest !== "string") return undefined;
		return { checkedAt: value.checkedAt, manifest: parseTrustedRuntimeManifest(value.manifest) };
	} catch {
		return undefined;
	}
}

export function writeCachedManifest(manifest: TrustedRuntimeManifest): void {
	const file = manifestCachePath();
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	atomicWriteFileSync(
		file,
		`${JSON.stringify({ checkedAt: Date.now(), manifest: JSON.stringify(manifest) }, null, 2)}\n`,
		{ mode: 0o600 },
	);
}

function manifestCachePath(): string {
	return path.join(runtimeRoot(), "runtime-manifest-cache.json");
}

export function readCachedOfficialRelease(key: string): CachedOfficialRelease | undefined {
	try {
		const file = officialCachePath(key);
		if (fs.statSync(file).size > 256 * 1024) return undefined;
		const value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<CachedOfficialRelease>;
		if (
			typeof value.checkedAt !== "number" ||
			typeof value.release?.version !== "string" ||
			typeof value.release.entry?.archive !== "string"
		) {
			return undefined;
		}
		compareRuntimeVersions(value.release.version, value.release.version);
		return value as CachedOfficialRelease;
	} catch {
		return undefined;
	}
}

export function writeCachedOfficialRelease(key: string, release: OfficialRegistryRelease): void {
	const file = officialCachePath(key);
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	atomicWriteFileSync(file, `${JSON.stringify({ checkedAt: Date.now(), release }, null, 2)}\n`, { mode: 0o600 });
}

function officialCachePath(key: string): string {
	if (!/^[a-z0-9_-]+$/u.test(key)) {
		throw new Error(`Invalid runtime cache platform key: ${key}`);
	}
	return path.join(runtimeRoot(), `official-registry-${key}.json`);
}

export function runtimeRoot(): string {
	return path.join(os.homedir(), ".local", "opt", "agy-acp");
}
