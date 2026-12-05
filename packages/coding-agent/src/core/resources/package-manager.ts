import {
	addSourceToSettings,
	checkForAvailableUpdates,
	getInstalledPath,
	installPackage,
	listConfiguredPackages,
	removePackage,
	removeSourceFromSettings,
	resolveExtensionSources,
	resolveResources,
	updatePackages,
} from "./package-manager/package-lifecycle.ts";
import {
	type ConfiguredPackage,
	createPackageManagerState,
	type MissingSourceAction,
	type PackageManager,
	type PackageManagerOptions,
	type PackageManagerState,
	type PackageUpdate,
	type ProgressCallback,
	type ResolvedPaths,
} from "./package-manager/types.ts";

export class DefaultPackageManager implements PackageManager {
	#state: PackageManagerState;

	constructor(options: PackageManagerOptions) {
		this.#state = createPackageManagerState(options);
	}

	setProgressCallback(callback: ProgressCallback | undefined): void {
		this.#state.progressCallback = callback;
	}

	addSourceToSettings(source: string, options?: { local?: boolean }): boolean {
		return addSourceToSettings(this.#state, source, options);
	}

	removeSourceFromSettings(source: string, options?: { local?: boolean }): boolean {
		return removeSourceFromSettings(this.#state, source, options);
	}

	getInstalledPath(source: string, scope: "user" | "project"): string | undefined {
		return getInstalledPath(this.#state, source, scope);
	}

	resolve(onMissing?: (source: string) => Promise<MissingSourceAction>): Promise<ResolvedPaths> {
		return resolveResources(this.#state, onMissing);
	}

	resolveExtensionSources(
		sources: string[],
		options?: { local?: boolean; temporary?: boolean },
	): Promise<ResolvedPaths> {
		return resolveExtensionSources(this.#state, sources, options);
	}

	listConfiguredPackages(): ConfiguredPackage[] {
		return listConfiguredPackages(this.#state);
	}

	install(source: string, options?: { local?: boolean; allowScripts?: boolean }): Promise<void> {
		return installPackage(this.#state, source, options);
	}

	async installAndPersist(source: string, options?: { local?: boolean; allowScripts?: boolean }): Promise<void> {
		await installPackage(this.#state, source, options);
		addSourceToSettings(this.#state, source, options);
	}

	remove(source: string, options?: { local?: boolean }): Promise<void> {
		return removePackage(this.#state, source, options);
	}

	async removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean> {
		await removePackage(this.#state, source, options);
		return removeSourceFromSettings(this.#state, source, options);
	}

	update(source?: string): Promise<void> {
		return updatePackages(this.#state, source);
	}

	checkForAvailableUpdates(): Promise<PackageUpdate[]> {
		return checkForAvailableUpdates(this.#state);
	}
}
