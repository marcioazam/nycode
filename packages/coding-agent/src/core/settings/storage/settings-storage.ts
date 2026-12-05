import { existsSync, mkdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import lockfile from "proper-lockfile";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import { writeFileAtomicSync } from "../../../fs/atomic-write.ts";
import { resolvePath } from "../../../fs/paths.ts";

export type SettingsScope = "global" | "project";

export interface SettingsStorage {
	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void;
}

export interface SettingsError {
	scope: SettingsScope;
	path?: string;
	error: Error;
}

export function toSettingsError(scope: SettingsScope, error: unknown, path?: string): SettingsError {
	return {
		scope,
		...(path ? { path } : {}),
		error: error instanceof Error ? error : new Error(String(error)),
	};
}

/**
 * Mode of a newly created settings file. The global file can carry `env` values, hooks and tokens of extensions, so
 * it is owner-only; a project file is meant to be shared with the repository and keeps the default mode.
 */
const NEW_FILE_MODE: Record<SettingsScope, number> = { global: 0o600, project: 0o666 };

export class FileSettingsStorage implements SettingsStorage {
	private globalSettingsPath: string;
	private projectSettingsPath: string;

	constructor(cwd: string, agentDir: string) {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		this.globalSettingsPath = join(resolvedAgentDir, "settings.json");
		this.projectSettingsPath = join(resolvedCwd, CONFIG_DIR_NAME, "settings.json");
	}

	private acquireLockSyncWithRetry(path: string): () => void {
		const maxAttempts = 10;
		const delayMs = 20;
		let lastError: unknown;

		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				return lockfile.lockSync(path, { realpath: false });
			} catch (error) {
				const code =
					typeof error === "object" && error !== null && "code" in error
						? String((error as { code?: unknown }).code)
						: undefined;
				if (code !== "ELOCKED" || attempt === maxAttempts) {
					throw error;
				}
				lastError = error;
				const start = Date.now();
				while (Date.now() - start < delayMs) {
					// Sleep synchronously to avoid changing callers to async.
				}
			}
		}

		throw lastError instanceof Error ? lastError : new Error("Failed to acquire settings lock");
	}

	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
		const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
		const dir = dirname(path);
		const mode = NEW_FILE_MODE[scope];

		let release: (() => void) | undefined;
		try {
			if (existsSync(dir)) {
				release = this.acquireLockSyncWithRetry(path);
				const current = existsSync(path) ? readFileSync(path, "utf-8") : undefined;
				const next = fn(current);
				if (next !== undefined) {
					writeFileAtomicSync(path, next, mode);
				}
				return;
			}

			// Directory does not exist yet: avoid creating it for read-only calls.
			let next = fn(undefined);
			if (next === undefined) {
				return;
			}
			mkdirSync(dir, { recursive: true });
			release = this.acquireLockSyncWithRetry(path);
			if (existsSync(path)) {
				next = fn(readFileSync(path, "utf-8"));
			}
			if (next !== undefined) {
				writeFileAtomicSync(path, next, mode);
			}
		} finally {
			if (release) {
				release();
			}
		}
	}
}

export class InMemorySettingsStorage implements SettingsStorage {
	private global: string | undefined;
	private project: string | undefined;

	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
		const current = scope === "global" ? this.global : this.project;
		const next = fn(current);
		if (next !== undefined) {
			if (scope === "global") {
				this.global = next;
			} else {
				this.project = next;
			}
		}
	}
}
