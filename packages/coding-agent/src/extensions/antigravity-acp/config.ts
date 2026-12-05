// Defaults (docs/harness/antigravity-acp-provider-2026-12-02.md, A4/A6): agy asks before sensitive operations
// (`default`) unless Nycode runs under bypass (`yolo`, agy's `--dangerously-skip-permissions`), read when the runtime
// starts; a saved `permissions` wins. Runtime updates are `manual`: nothing reaches the network at startup.
import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "../../config.ts";
import { isBypassOn } from "../../core/permissions/bypass-state.ts";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";

export type PermissionMode = "default" | "auto_edit" | "yolo";
export type RuntimeUpdateMode = "automatic" | "notify" | "manual";
export type ToolActivityMode = "off" | "compact" | "full";

export interface AntigravityAcpConfig {
	permissions: PermissionMode;
	runtimeUpdates: RuntimeUpdateMode;
	toolActivity: ToolActivityMode;
	nativeWorkflows: boolean;
}

export function resolveConfigRoot(): string {
	return path.join(getAgentDir(), "antigravity-acp-provider");
}

// agy writes files (skills and system state) into the cwd of a session. Sessions that only read
// models, quota or auth use this folder, so they do not write into the user's workspace.
export function resolveUtilityCwd(): string {
	const dir = path.join(resolveConfigRoot(), "utility-cwd");
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}

export function resolveConfigPath(): string {
	return path.join(resolveConfigRoot(), "config.json");
}

export function loadConfig(file = resolveConfigPath()): AntigravityAcpConfig {
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
			permissions?: unknown;
			runtimeUpdates?: unknown;
			toolActivity?: unknown;
			nativeWorkflows?: unknown;
		};
		return {
			permissions: isPermissionMode(parsed.permissions) ? parsed.permissions : defaultPermissionMode(),
			runtimeUpdates: isRuntimeUpdateMode(parsed.runtimeUpdates) ? parsed.runtimeUpdates : "manual",
			toolActivity: isToolActivityMode(parsed.toolActivity) ? parsed.toolActivity : "compact",
			nativeWorkflows: parsed.nativeWorkflows === true,
		};
	} catch {
		// Missing or malformed configuration uses the documented defaults.
	}
	return {
		permissions: defaultPermissionMode(),
		runtimeUpdates: "manual",
		toolActivity: "compact",
		nativeWorkflows: false,
	};
}

function defaultPermissionMode(): PermissionMode {
	return isBypassOn() ? "yolo" : "default";
}

export function savePermissionMode(mode: PermissionMode, file = resolveConfigPath()): void {
	writeConfig({ ...loadConfig(file), permissions: mode }, file);
}

export function saveRuntimeUpdateMode(mode: RuntimeUpdateMode, file = resolveConfigPath()): void {
	writeConfig({ ...loadConfig(file), runtimeUpdates: mode }, file);
}

export function saveToolActivityMode(mode: ToolActivityMode, file = resolveConfigPath()): void {
	writeConfig({ ...loadConfig(file), toolActivity: mode }, file);
}

function writeConfig(config: AntigravityAcpConfig, file: string): void {
	const directory = path.dirname(file);
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	atomicWriteFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

export function isPermissionMode(value: unknown): value is PermissionMode {
	return value === "default" || value === "auto_edit" || value === "yolo";
}

export function isRuntimeUpdateMode(value: unknown): value is RuntimeUpdateMode {
	return value === "automatic" || value === "notify" || value === "manual";
}

export function isToolActivityMode(value: unknown): value is ToolActivityMode {
	return value === "off" || value === "compact" || value === "full";
}

export function permissionModeLabel(mode: PermissionMode): string {
	if (mode === "auto_edit") return "auto-edit";
	return mode;
}
