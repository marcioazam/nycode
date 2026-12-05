/**
 * Managed settings: the enterprise policy file.
 *
 * Nycode reads managed-settings.json from an OS-level location that IT
 * deploys and that is not user- or repo-writable in the normal flow, so keys
 * sourced from it carry organizational authority (managed `claudeMd`, exclusion
 * lists, MCP allow/deny). Managed-only keys are honored from this file alone:
 * the same key in user or project settings is ignored, so a repository or a
 * local settings edit can neither impersonate nor override the policy.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { isRecord } from "../util/values.ts";

/** The OS managed-settings.json path of Nycode per platform (D-62: no other tool's policy file is read). */
export function managedSettingsPath(platform: NodeJS.Platform = process.platform): string {
	if (platform === "darwin") return "/Library/Application Support/Nycode/managed-settings.json";
	if (platform === "win32") return String.raw`C:\Program Files\Nycode\managed-settings.json`;
	return "/etc/nycode/managed-settings.json";
}

let managedSettingsFileOverride: string | undefined;

/** Test seam: override the managed-settings.json path readers consult. */
export function setManagedSettingsPath(file?: string): void {
	managedSettingsFileOverride = file;
}

/** The managed-settings.json path in effect, honoring the test-seam override and env override. */
export function managedSettingsFile(): string {
	return managedSettingsFileOverride ?? process.env.NYCODE_TEST_MANAGED_SETTINGS_FILE ?? managedSettingsPath();
}

/** The managed-settings.d drop-in directory alongside managed-settings.json. */
export function managedSettingsDropInDir(managedFile: string = managedSettingsFile()): string {
	return path.join(path.dirname(managedFile), "managed-settings.d");
}

/** Paths to watch for managed settings changes (base file and drop-in directory). */
export function managedSettingsWatchPaths(managedFile: string = managedSettingsFile()): string[] {
	return [managedFile, managedSettingsDropInDir(managedFile)];
}

/** The managed-mcp.json path: a sibling of managed-settings.json (same directory). Derived
 * through the same test seam so a test can write both into one temp dir. */
export function managedMcpPath(managedFile?: string): string {
	if (
		managedFile === undefined &&
		managedSettingsFileOverride === undefined &&
		process.env.NYCODE_TEST_MANAGED_MCP_FILE
	) {
		return process.env.NYCODE_TEST_MANAGED_MCP_FILE;
	}
	return path.join(path.dirname(managedFile ?? managedSettingsFile()), "managed-mcp.json");
}

/** Files already reported as unparsable. Managed settings are read from sixteen call
 * sites, several of them once per turn, so one warning per broken file is the whole
 * budget; the same warn-once shape project-approval.ts uses for its runtime notice. */
const warnedUnparsable = new Set<string>();

function readOneSettingsFile(file: string): Record<string, unknown> {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return {}; // no such file: genuinely no managed policy on this machine
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (isRecord(parsed)) return parsed;
	} catch {
		// Present but unparsable is an administrator's typo, not an absent policy. Silence
		// there disabled every policy the file carries (exclusion lists, MCP allow and deny,
		// enabledPlugins, disableAllHooks) on every session, with nothing said anywhere.
		if (!warnedUnparsable.has(file)) {
			warnedUnparsable.add(file);
			console.warn(`nycode: ignoring ${file}: not valid JSON; the managed policy it carries is not applied`);
		}
	}
	return {};
}

/** Claude's managed-settings.d merge rules: a later single value replaces, lists
 * combine with duplicates removed, and nested blocks merge key by key with each
 * key following these same rules. */
const RESERVED_MANAGED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function mergeManagedKey(base: unknown, next: unknown): unknown {
	if (Array.isArray(base) && Array.isArray(next)) return [...new Set([...base, ...next])];
	if (isRecord(base) && isRecord(next)) {
		const merged: Record<string, unknown> = { ...base };
		for (const [key, value] of Object.entries(next)) {
			if (RESERVED_MANAGED_KEYS.has(key)) continue;
			merged[key] = Object.hasOwn(merged, key) ? mergeManagedKey(merged[key], value) : value;
		}
		return merged;
	}
	return next;
}

/** The parsed managed settings object, or {} when absent or malformed. Claude also
 * merges an optional managed-settings.d/ directory next to the file: every *.json
 * in alphabetical order after the base file, hidden files and non-json ignored. */
export function readManagedSettings(file: string = managedSettingsFile()): Record<string, unknown> {
	let merged = readOneSettingsFile(file);
	const dropInDir = managedSettingsDropInDir(file);
	let entries: string[];
	try {
		entries = fs.readdirSync(dropInDir);
	} catch {
		return merged;
	}
	for (const entry of entries
		.filter((name) => name.endsWith(".json") && !name.startsWith("."))
		.sort((a, b) => a.localeCompare(b, "en"))) {
		merged = mergeManagedKey(merged, readOneSettingsFile(path.join(dropInDir, entry))) as Record<string, unknown>;
	}
	return merged;
}
