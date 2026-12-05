import { backupCorruptFileOnceSync } from "../../../fs/atomic-write.ts";
import type { Settings } from "../settings-schema.ts";
import {
	type SettingsError,
	type SettingsScope,
	type SettingsStorage,
	toSettingsError,
} from "../storage/settings-storage.ts";
import { deepMergeSettings, isMergeableObject } from "./settings-merge.ts";
import { parseSettingsText } from "./settings-migration.ts";

export type SettingsPaths = Partial<Record<SettingsScope, string>>;

type ModifiedFields = { fields: Set<keyof Settings>; nested: Map<keyof Settings, Set<string>> };

function emptyModified(): ModifiedFields {
	return { fields: new Set(), nested: new Map() };
}

function cloneModified(source: ModifiedFields): ModifiedFields {
	const nested = new Map<keyof Settings, Set<string>>();
	for (const [key, value] of source.nested.entries()) nested.set(key, new Set(value));
	return { fields: new Set(source.fields), nested };
}

function loadFromStorage(storage: SettingsStorage, scope: SettingsScope, projectTrusted: boolean): Settings {
	// An untrusted project's settings are never read: none of its keys may reach the effective settings.
	if (scope === "project" && !projectTrusted) return {};
	let content: string | undefined;
	storage.withLock(scope, (current) => {
		content = current;
		return undefined;
	});
	return content ? parseSettingsText(content) : {};
}

function tryLoadFromStorage(
	storage: SettingsStorage,
	scope: SettingsScope,
	projectTrusted: boolean,
): { settings: Settings; error: Error | null } {
	try {
		return { settings: loadFromStorage(storage, scope, projectTrusted), error: null };
	} catch (error) {
		return { settings: {}, error: error instanceof Error ? error : new Error(String(error)) };
	}
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
	if (value === undefined) {
		Reflect.deleteProperty(target, key);
		return;
	}
	Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

function sanitizeProjectLayer(global: Settings, project: Settings): Settings {
	let sanitized: Settings = project;
	if (project.permissions && Object.hasOwn(project.permissions, "engine")) {
		const { engine: _ignoredEngine, ...restPermissions } = project.permissions;
		sanitized = { ...sanitized, permissions: restPermissions };
	}
	if (project.sandbox) {
		const {
			mode: projectMode,
			allowNetwork: projectAllowNetwork,
			writableRoots: _ignoredWritableRoots,
			...restSandbox
		} = project.sandbox;
		const nextSandbox = {
			...restSandbox,
			...(projectMode !== undefined && !(global.sandbox?.mode === "workspace-write" && projectMode === "off")
				? { mode: projectMode }
				: {}),
			...(projectAllowNetwork !== undefined &&
			!(global.sandbox?.allowNetwork === false && projectAllowNetwork === true)
				? { allowNetwork: projectAllowNetwork }
				: {}),
		};
		sanitized = { ...sanitized, sandbox: nextSandbox };
	}
	return sanitized;
}

function mergeEffectiveSettings(global: Settings, project: Settings): Settings {
	return deepMergeSettings(global, sanitizeProjectLayer(global, project));
}

/**
 * The state behind `SettingsManager`: the global and project layers, their merge, which fields this session changed,
 * and the serialized write queue. Writes merge only the changed fields into the current file under the storage lock.
 */
export class SettingsStore {
	readonly storage: SettingsStorage;
	readonly paths: SettingsPaths;
	global: Settings;
	project: Settings;
	/** Global and project merged, with overrides. */
	settings: Settings;
	projectTrusted: boolean;
	private modifiedGlobal = emptyModified();
	private modifiedProject = emptyModified();
	private globalLoadError: Error | null;
	private projectLoadError: Error | null;
	private writeQueue: Promise<void> = Promise.resolve();
	private errors: SettingsError[] = [];

	private constructor(storage: SettingsStorage, projectTrusted: boolean, paths: SettingsPaths) {
		this.storage = storage;
		this.projectTrusted = projectTrusted;
		this.paths = paths;
		const globalLoad = tryLoadFromStorage(storage, "global", projectTrusted);
		const projectLoad = tryLoadFromStorage(storage, "project", projectTrusted);
		this.global = globalLoad.settings;
		this.project = projectLoad.settings;
		this.globalLoadError = globalLoad.error;
		this.projectLoadError = projectLoad.error;
		if (globalLoad.error) {
			if (paths.global) backupCorruptFileOnceSync(paths.global);
			this.recordError("global", globalLoad.error);
		}
		if (projectLoad.error) {
			if (paths.project) backupCorruptFileOnceSync(paths.project);
			this.recordError("project", projectLoad.error);
		}
		this.settings = mergeEffectiveSettings(this.global, this.project);
	}

	static load(storage: SettingsStorage, projectTrusted: boolean, paths: SettingsPaths = {}): SettingsStore {
		return new SettingsStore(storage, projectTrusted, paths);
	}

	setProjectTrusted(trusted: boolean): void {
		if (this.projectTrusted === trusted) return;
		this.projectTrusted = trusted;
		this.modifiedProject = emptyModified();
		if (!trusted) {
			this.project = {};
			this.projectLoadError = null;
		} else {
			const projectLoad = tryLoadFromStorage(this.storage, "project", trusted);
			this.project = projectLoad.settings;
			this.projectLoadError = projectLoad.error;
			if (projectLoad.error) {
				if (this.paths.project) backupCorruptFileOnceSync(this.paths.project);
				this.recordError("project", projectLoad.error);
			}
		}
		this.settings = mergeEffectiveSettings(this.global, this.project);
	}

	async reload(): Promise<void> {
		await this.writeQueue;
		const globalLoad = tryLoadFromStorage(this.storage, "global", this.projectTrusted);
		if (!globalLoad.error) {
			this.global = globalLoad.settings;
			this.globalLoadError = null;
		} else {
			this.globalLoadError = globalLoad.error;
			this.recordError("global", globalLoad.error);
		}
		this.modifiedGlobal = emptyModified();
		this.modifiedProject = emptyModified();
		const projectLoad = tryLoadFromStorage(this.storage, "project", this.projectTrusted);
		if (!projectLoad.error) {
			this.project = projectLoad.settings;
			this.projectLoadError = null;
		} else {
			this.projectLoadError = projectLoad.error;
			this.recordError("project", projectLoad.error);
		}
		this.settings = mergeEffectiveSettings(this.global, this.project);
	}

	applyOverrides(overrides: Partial<Settings>): void {
		this.settings = deepMergeSettings(this.settings, overrides);
	}

	/** Set or clear one global field and queue its write. */
	setGlobal<K extends keyof Settings>(field: K, value: Settings[K] | undefined): void {
		if (value === undefined) {
			Reflect.deleteProperty(this.global, field);
		} else {
			Object.assign(this.global, { [field]: value });
		}
		this.saveGlobal(field);
	}

	/** Record that this session changed a global field, for a write that changes several fields at once. */
	markGlobalModified(field: keyof Settings): void {
		markModified(this.modifiedGlobal, field, []);
	}

	/** Record that this session changed a global field (or one key of it), then queue its write. */
	saveGlobal(field: keyof Settings, ...nestedKeys: string[]): void {
		markModified(this.modifiedGlobal, field, nestedKeys);
		this.settings = mergeEffectiveSettings(this.global, this.project);
		// A global file that failed to parse is not overwritten: its backup and the user's fix come first.
		if (this.globalLoadError) return;
		const snapshot = structuredClone(this.global);
		const modified = cloneModified(this.modifiedGlobal);
		this.enqueueWrite("global", () => this.persist("global", snapshot, modified));
	}

	/** Change one field of the project file (the project must be trusted), then queue its write. */
	updateProject(field: keyof Settings, update: (settings: Settings) => void): void {
		this.assertProjectTrustedForWrite();
		const project = structuredClone(this.project);
		update(project);
		markModified(this.modifiedProject, field, []);
		this.project = project;
		this.settings = mergeEffectiveSettings(this.global, this.project);
		if (this.projectLoadError) return;
		const snapshot = structuredClone(this.project);
		const modified = cloneModified(this.modifiedProject);
		this.enqueueWrite("project", () => this.persist("project", snapshot, modified));
	}

	async flush(): Promise<void> {
		await this.writeQueue;
	}

	drainErrors(): SettingsError[] {
		const drained = this.errors;
		this.errors = [];
		return drained;
	}

	recordError(scope: SettingsScope, error: unknown): void {
		this.errors.push(toSettingsError(scope, error, this.paths[scope]));
	}

	private assertProjectTrustedForWrite(): void {
		if (!this.projectTrusted) throw new Error("Project is not trusted; refusing to write project settings");
	}

	private enqueueWrite(scope: SettingsScope, task: () => void): void {
		this.writeQueue = this.writeQueue
			.then(() => {
				if (scope === "project") this.assertProjectTrustedForWrite();
				task();
				if (scope === "global") this.modifiedGlobal = emptyModified();
				else this.modifiedProject = emptyModified();
			})
			.catch((error) => {
				this.recordError(scope, error);
			});
	}

	private persist(scope: SettingsScope, snapshot: Settings, modified: ModifiedFields): void {
		this.storage.withLock(scope, (current) => {
			const currentFileSettings = current ? parseSettingsText(current) : {};
			const merged: Record<string, unknown> = { ...currentFileSettings };
			for (const field of modified.fields) {
				const value: unknown = snapshot[field];
				const nestedKeys = modified.nested.get(field);
				if (nestedKeys && isMergeableObject(value)) {
					const baseNested = currentFileSettings[field];
					const mergedNested: Record<string, unknown> = isMergeableObject(baseNested) ? { ...baseNested } : {};
					for (const nestedKey of nestedKeys) {
						setOwnProperty(mergedNested, nestedKey, value[nestedKey]);
					}
					setOwnProperty(merged, field, mergedNested);
				} else {
					setOwnProperty(merged, field, value);
				}
			}
			return JSON.stringify(merged, null, 2);
		});
	}
}

function markModified(target: ModifiedFields, field: keyof Settings, nestedKeys: readonly string[]): void {
	target.fields.add(field);
	if (nestedKeys.length === 0) return;
	let nested = target.nested.get(field);
	if (!nested) {
		nested = new Set();
		target.nested.set(field, nested);
	}
	for (const key of nestedKeys) nested.add(key);
}
