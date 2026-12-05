import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { gt, maxSatisfying, rcompare, satisfies } from "semver";
import { markPathIgnoredByCloudSync } from "../../../fs/paths.ts";
import { isOfflineModeEnabled } from "../../../management-http/offline-mode.ts";
import { stripBom } from "../../../text/bom.ts";
import { backupNpmProject } from "../../package-install/npm-backup.ts";
import { RESOURCE_TYPES } from "../discovery/file-discovery.ts";
import { hasGlobPattern, isOverridePattern } from "../discovery/pattern-matching.ts";
import { readNycodeManifest } from "../nycode-manifest.ts";
import { commandOps, NETWORK_TIMEOUT_MS, renameWithRetrySync } from "./command-runner.ts";
import { refuseNpmOptionOperand } from "./source-parsing.ts";
import {
	emitProgress,
	getManagedNpmInstallPath,
	getNpmInstallRoot,
	type InstalledSourceScope,
	type NpmCommand,
	type NpmSource,
	type NpmUpdateTarget,
	type PackageManagerState,
	resolveManagedNpmPackagePath,
	type SourceScope,
	withProgress,
} from "./types.ts";

export function ensureGitIgnore(dir: string): void {
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
	const ignorePath = join(dir, ".gitignore");
	if (!existsSync(ignorePath)) {
		writeFileSync(ignorePath, "*\n!.gitignore\n", "utf-8");
	}
}

export function ensureNpmProject(installRoot: string): void {
	if (!existsSync(installRoot)) {
		mkdirSync(installRoot, { recursive: true });
	}
	markPathIgnoredByCloudSync(installRoot);
	ensureGitIgnore(installRoot);
	const packageJsonPath = join(installRoot, "package.json");
	if (!existsSync(packageJsonPath)) {
		const pkgJson = { name: "nycode-extensions", private: true };
		writeFileSync(packageJsonPath, JSON.stringify(pkgJson, null, 2), "utf-8");
	}
}

export function getNpmCommand(state: PackageManagerState): NpmCommand {
	const configuredCommand = state.settingsManager.getNpmCommand();
	if (!configuredCommand || configuredCommand.length === 0) {
		return { command: "npm", args: [] };
	}
	const [command, ...args] = configuredCommand;
	if (!command) {
		throw new Error("Invalid npmCommand: first array entry must be a non-empty command");
	}
	return { command, args };
}

export function getPackageManagerName(state: PackageManagerState): string {
	const npmCommand = getNpmCommand(state);
	const normalizeCommandName = (command: string): string => basename(command).replace(/\.(cmd|exe)$/i, "");
	const supportedPackageManagers = new Set(["npm", "pnpm", "bun"]);
	const directCommand = normalizeCommandName(npmCommand.command);
	const separatorIndex = npmCommand.args.lastIndexOf("--");
	if (separatorIndex >= 0) {
		const wrappedCommand = npmCommand.args[separatorIndex + 1];
		return wrappedCommand ? normalizeCommandName(wrappedCommand) : directCommand;
	}
	if (supportedPackageManagers.has(directCommand)) return directCommand;

	const wrappedPackageManagers = [
		...new Set(npmCommand.args.map(normalizeCommandName).filter((command) => supportedPackageManagers.has(command))),
	];
	if (wrappedPackageManagers.length > 1) {
		throw new Error(`Ambiguous npmCommand package managers: ${wrappedPackageManagers.join(", ")}`);
	}
	return wrappedPackageManagers[0] ?? directCommand;
}

export function shouldAllowScripts(allowScripts?: boolean): boolean {
	return allowScripts === true && process.env.NYCODE_DENY_NPM_SCRIPTS !== "1";
}

export function getGitDependencyInstallArgs(state: PackageManagerState, allowScripts?: boolean): string[] {
	const scriptFlag = shouldAllowScripts(allowScripts) ? [] : ["--ignore-scripts"];
	switch (getPackageManagerName(state)) {
		case "bun":
			return ["install", "--omit=dev", "--omit=peer", ...scriptFlag];
		case "pnpm":
			return [
				"install",
				"--prod",
				"--config.auto-install-peers=false",
				"--config.strict-peer-dependencies=false",
				"--config.strict-dep-builds=false",
				...scriptFlag,
			];
		case "npm":
			return ["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", ...scriptFlag];
		default:
			return ["install", ...scriptFlag];
	}
}

export function getNpmInstallArgs(
	state: PackageManagerState,
	specs: string[],
	root: string,
	allowScripts?: boolean,
): string[] {
	for (const spec of specs) {
		refuseNpmOptionOperand(spec);
	}
	// npm writes broken nested package-lock.json paths when --prefix goes through a symlink.
	const installRoot = existsSync(root) ? realpathSync(root) : root;
	const packageManagerName = getPackageManagerName(state);
	const scriptFlag = shouldAllowScripts(allowScripts) ? [] : ["--ignore-scripts"];
	// Extension packages run inside Nycode and resolve Nycode APIs through loader aliases/virtual modules.
	// Disable peer dependency resolution for managed installs (npm's --legacy-peer-deps, and
	// equivalent bun/pnpm settings) so package managers do not install or solve host-provided
	// @nycode/nycode-* peers. Stale auto-installed Nycode peers can otherwise block updates.
	if (packageManagerName === "bun") {
		return ["install", ...specs, "--cwd", installRoot, "--omit=peer", ...scriptFlag];
	}
	if (packageManagerName === "pnpm") {
		return [
			"install",
			...specs,
			"--prefix",
			installRoot,
			"--config.auto-install-peers=false",
			"--config.strict-peer-dependencies=false",
			"--config.strict-dep-builds=false",
			...scriptFlag,
		];
	}
	// npm audit fix would run without --legacy-peer-deps and install Nycode peers, so skip audit advice.
	return [
		"install",
		...specs,
		"--prefix",
		installRoot,
		"--legacy-peer-deps",
		"--no-audit",
		"--no-fund",
		...scriptFlag,
	];
}

export async function runNpmCommand(
	state: PackageManagerState,
	args: string[],
	options?: { cwd?: string },
): Promise<void> {
	const npmCommand = getNpmCommand(state);
	if (state.commandOutput === "capture") {
		await commandOps.runCommand(npmCommand.command, [...npmCommand.args, ...args], {
			...options,
			commandOutput: "capture",
		});
		return;
	}
	await commandOps.runCommand(npmCommand.command, [...npmCommand.args, ...args], options);
}

export function runNpmCommandSync(state: PackageManagerState, args: string[]): string {
	const npmCommand = getNpmCommand(state);
	return commandOps.runCommandSync(npmCommand.command, [...npmCommand.args, ...args]);
}

export function getGlobalNpmRoot(state: PackageManagerState): string {
	const npmCommand = getNpmCommand(state);
	const commandKey = [npmCommand.command, ...npmCommand.args].join("\0");
	if (state.globalNpmRoot && state.globalNpmRootCommandKey === commandKey) {
		return state.globalNpmRoot;
	}
	if (getPackageManagerName(state) === "bun") {
		const binDir = npmOps.runNpmCommandSync(state, ["pm", "bin", "-g"]).trim();
		state.globalNpmRoot = join(dirname(binDir), "install", "global", "node_modules");
	} else {
		state.globalNpmRoot = npmOps.runNpmCommandSync(state, ["root", "-g"]).trim();
	}
	state.globalNpmRootCommandKey = commandKey;
	return state.globalNpmRoot;
}

export function getPnpmGlobalPackagePath(state: PackageManagerState, packageName: string): string | undefined {
	if (getPackageManagerName(state) !== "pnpm") {
		return undefined;
	}

	const output = npmOps.runNpmCommandSync(state, ["list", "-g", "--depth", "0", "--json"]);
	const entries = JSON.parse(output) as Array<{ dependencies?: Record<string, { path?: string }> }>;
	for (const entry of entries) {
		const path = entry.dependencies?.[packageName]?.path;
		if (path) return path;
	}
	return undefined;
}

export function getLegacyGlobalNpmInstallPath(state: PackageManagerState, source: NpmSource): string | undefined {
	try {
		return (
			getPnpmGlobalPackagePath(state, source.name) ??
			resolveManagedNpmPackagePath(npmOps.getGlobalNpmRoot(state), source.name)
		);
	} catch {
		return undefined;
	}
}

export function getNpmInstallPath(state: PackageManagerState, source: NpmSource, scope: SourceScope): string {
	const managedPath = getManagedNpmInstallPath(state, source, scope);
	if (scope !== "user" || existsSync(managedPath)) {
		return managedPath;
	}
	const legacyPath = getLegacyGlobalNpmInstallPath(state, source);
	return legacyPath && existsSync(legacyPath) ? legacyPath : managedPath;
}

export function getInstalledNpmVersion(installedPath: string): string | undefined {
	const packageJsonPath = join(installedPath, "package.json");
	if (!existsSync(packageJsonPath)) return undefined;
	try {
		const content = readFileSync(packageJsonPath, "utf-8");
		const pkg = JSON.parse(stripBom(content)) as { version?: string };
		return pkg.version;
	} catch {
		return undefined;
	}
}

export async function getLatestNpmVersion(
	state: PackageManagerState,
	packageSpec: string,
	range?: string,
): Promise<string> {
	refuseNpmOptionOperand(packageSpec);
	const npmCommand = getNpmCommand(state);
	const stdout = await commandOps.runCommandCapture(
		npmCommand.command,
		[...npmCommand.args, "view", packageSpec, "version", "--json"],
		{ cwd: state.cwd, timeoutMs: NETWORK_TIMEOUT_MS },
	);
	const raw = stdout.trim();
	if (!raw) throw new Error("Empty response from npm view");
	const parsed = JSON.parse(raw) as unknown;
	if (typeof parsed === "string") {
		return parsed;
	}
	if (Array.isArray(parsed)) {
		const versions = parsed.filter((value): value is string => typeof value === "string" && value.length > 0);
		const latest = range ? maxSatisfying(versions, range) : [...versions].sort(rcompare)[0];
		if (latest) return latest;
	}
	throw new Error("Unexpected response from npm view");
}

export async function installedNpmMatchesConfiguredVersion(source: NpmSource, installedPath: string): Promise<boolean> {
	const installedVersion = getInstalledNpmVersion(installedPath);
	if (!installedVersion) {
		return false;
	}
	return source.range ? satisfies(installedVersion, source.range) : true;
}

export async function npmHasAvailableUpdate(
	state: PackageManagerState,
	source: NpmSource,
	installedPath: string,
): Promise<boolean> {
	if (isOfflineModeEnabled()) {
		return false;
	}

	const installedVersion = getInstalledNpmVersion(installedPath);
	if (!installedVersion) {
		return false;
	}

	try {
		const targetVersion = await npmOps.getLatestNpmVersion(
			state,
			source.version ? source.spec : source.name,
			source.range,
		);
		return gt(targetVersion, installedVersion);
	} catch {
		return false;
	}
}

export async function shouldUpdateNpmSource(
	state: PackageManagerState,
	source: NpmSource,
	scope: InstalledSourceScope,
): Promise<{ shouldUpdate: boolean; installedVersion?: string; targetVersion?: string }> {
	const installedPath = getManagedNpmInstallPath(state, source, scope);
	const installedVersion = existsSync(installedPath) ? getInstalledNpmVersion(installedPath) : undefined;
	if (!installedVersion) {
		return { shouldUpdate: true };
	}

	try {
		const targetVersion = await npmOps.getLatestNpmVersion(
			state,
			source.version ? source.spec : source.name,
			source.range,
		);
		return { shouldUpdate: gt(targetVersion, installedVersion), installedVersion, targetVersion };
	} catch {
		// Preserve existing update behavior when version lookup fails.
		return { shouldUpdate: true, installedVersion };
	}
}

/** The installed package exists, carries the expected name and has every plain resource path its manifest declares. */
function assertInstalledNpmPackage(installRoot: string, name: string): void {
	const packageRoot = join(installRoot, "node_modules", name);
	const packageJsonPath = join(packageRoot, "package.json");
	if (!existsSync(packageJsonPath)) {
		throw new Error(`npm did not install ${name}: ${packageJsonPath} is missing`);
	}
	let installedName: unknown;
	try {
		const parsed: unknown = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8")));
		installedName = typeof parsed === "object" && parsed !== null && "name" in parsed ? parsed.name : undefined;
	} catch {
		throw new Error(`npm installed ${name} with an unreadable package.json`);
	}
	if (installedName !== name) {
		throw new Error(`npm installed a package named "${String(installedName)}" where ${name} was expected`);
	}
	const manifest = readNycodeManifest(packageJsonPath);
	for (const resourceType of RESOURCE_TYPES) {
		// Patterns (globs, `!`/`+`/`-` overrides) can legitimately match nothing; only plain paths must exist.
		for (const entry of manifest?.[resourceType] ?? []) {
			if (isOverridePattern(entry) || hasGlobPattern(entry)) continue;
			if (!existsSync(resolve(packageRoot, entry))) {
				throw new Error(
					`${name}: ${resourceType} entry "${entry}" declared in package.json is missing from the installed package`,
				);
			}
		}
	}
}

/**
 * Run an npm install of `names` into the shared project and check the result. npm already verifies each tarball's
 * integrity against the registry and the lockfile; this guards the outcome: any failure (npm's, or an installed
 * package that is missing, misnamed or lacks a resource its manifest declares) restores the previous project files and
 * packages and throws.
 */
async function runNpmInstallWithRollback(
	state: PackageManagerState,
	names: string[],
	installRoot: string,
	args: string[],
): Promise<void> {
	const backup = backupNpmProject(installRoot, names, renameWithRetrySync);
	try {
		await npmOps.runNpmCommand(state, args);
		for (const name of names) assertInstalledNpmPackage(installRoot, name);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		// Limit: only `names` are restored; dependencies npm hoisted or changed elsewhere in node_modules are not.
		try {
			backup.restore();
		} catch (restoreError) {
			throw new AggregateError(
				[error, restoreError],
				`${reason}; the previous install could not be restored, backup kept at ${backup.dir}`,
			);
		}
		throw new Error(`rolled back to the previous install: ${reason}`, { cause: error });
	}
	backup.discard();
}

export async function installNpm(
	state: PackageManagerState,
	source: NpmSource,
	scope: SourceScope,
	temporary: boolean,
	allowScripts?: boolean,
): Promise<void> {
	refuseNpmOptionOperand(source.spec);
	const installRoot = getNpmInstallRoot(state, scope, temporary);
	ensureNpmProject(installRoot);
	const args = getNpmInstallArgs(state, [source.spec], installRoot, allowScripts);
	// Temporary installs are disposable cache: no backup.
	if (temporary) await npmOps.runNpmCommand(state, args);
	else await runNpmInstallWithRollback(state, [source.name], installRoot, args);
}

export async function installNpmBatch(
	state: PackageManagerState,
	names: string[],
	specs: string[],
	scope: InstalledSourceScope,
): Promise<void> {
	for (const spec of specs) {
		refuseNpmOptionOperand(spec);
	}
	const installRoot = getNpmInstallRoot(state, scope, false);
	ensureNpmProject(installRoot);
	await runNpmInstallWithRollback(state, names, installRoot, getNpmInstallArgs(state, specs, installRoot));
}

export async function uninstallNpm(state: PackageManagerState, source: NpmSource, scope: SourceScope): Promise<void> {
	refuseNpmOptionOperand(source.name);
	const root = getNpmInstallRoot(state, scope, false);
	if (!existsSync(root)) {
		return;
	}
	// npm writes broken nested package-lock.json paths when --prefix goes through a symlink.
	const installRoot = realpathSync(root);
	const packageManagerName = getPackageManagerName(state);
	if (packageManagerName === "bun") {
		await npmOps.runNpmCommand(state, ["uninstall", source.name, "--cwd", installRoot, "--ignore-scripts"]);
		return;
	}
	const args = ["uninstall", source.name, "--prefix", installRoot];
	if (packageManagerName !== "pnpm") {
		args.push("--legacy-peer-deps", "--no-audit", "--no-fund");
	}
	args.push("--ignore-scripts");
	await npmOps.runNpmCommand(state, args);
}

/**
 * npm can resolve stale registry metadata shortly after a publish and install the old
 * version without an error. Warn when an announced update did not change the installed version.
 */
export function reportUnchangedNpmUpdates(
	state: PackageManagerState,
	sources: NpmUpdateTarget[],
	scope: InstalledSourceScope,
): void {
	for (const entry of sources) {
		if (!entry.installedVersion || !entry.targetVersion) {
			continue;
		}
		const installedPath = getManagedNpmInstallPath(state, entry.parsed, scope);
		const versionAfter = getInstalledNpmVersion(installedPath);
		if (versionAfter !== entry.installedVersion) {
			continue;
		}
		emitProgress(state, {
			type: "progress",
			action: "update",
			source: entry.source,
			message: `${entry.source} is still ${versionAfter} (registry reports ${entry.targetVersion}); npm registry metadata may be stale, try again in a few minutes`,
		});
	}
}

export async function updateNpmBatch(
	state: PackageManagerState,
	sources: NpmUpdateTarget[],
	scope: InstalledSourceScope,
): Promise<void> {
	const first = sources[0];
	if (first === undefined) {
		return;
	}

	const sourceLabel = sources.length === 1 ? first.source : `${scope} npm packages`;
	const message = sources.length === 1 ? `Updating ${first.source}...` : `Updating ${scope} npm packages...`;
	const specs = sources.map((entry) => (entry.parsed.version ? entry.parsed.spec : `${entry.parsed.name}@latest`));

	await withProgress(state, "update", sourceLabel, message, async () => {
		await npmOps.installNpmBatch(
			state,
			sources.map((entry) => entry.parsed.name),
			specs,
			scope,
		);
	});

	reportUnchangedNpmUpdates(state, sources, scope);
}

export const npmOps = {
	getGlobalNpmRoot,
	runNpmCommand,
	runNpmCommandSync,
	getLatestNpmVersion,
	npmHasAvailableUpdate,
	shouldUpdateNpmSource,
	installNpm,
	installNpmBatch,
	uninstallNpm,
	updateNpmBatch,
};
