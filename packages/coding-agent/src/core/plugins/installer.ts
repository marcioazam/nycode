/**
 * Safe plugin cache installer, `installed_plugins.json` manager, `--ignore-scripts`
 * dependency hydration, and `0o600` `userConfig` secret storage (`CLAUDE_PLUGIN_OPTION_<KEY>`).
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir } from "../../config.ts";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";
import { readManagedExtensionPolicy } from "../extensions/isolation/policy.ts";
import type { ManagedExtensionPolicy } from "../extensions/types.ts";
import {
	assertMarketplaceAllowed,
	fetchArchivePlugin,
	fetchGitSubdir,
	findMarketplacePlugin,
	readMarketplaceManifest,
} from "./marketplace.ts";
import { type PluginValidationReport, validatePluginDirectory } from "./validator.ts";

export interface InstalledPluginRecord {
	id: string;
	name: string;
	marketplace: string;
	version: string;
	scope: "user" | "project";
	installPath: string;
	installedAt: string;
	renamedFrom?: string;
}

interface InstalledPluginsFile {
	version: 2;
	plugins: Record<string, InstalledPluginRecord[]>;
}

export interface InstallPluginOptions {
	marketplaceRoot: string;
	marketplaceUrl?: string;
	marketplaceRepo?: string;
	pluginName: string;
	agentDir?: string;
	scope?: "user" | "project";
	policy?: ManagedExtensionPolicy;
	fetchImpl?: typeof fetch;
	skipNpmInstall?: boolean;
}

export interface InstallPluginResult {
	record: InstalledPluginRecord;
	validation: PluginValidationReport;
	renamedFrom?: string;
}

function safeSegment(value: string): string {
	const cleaned = value.trim().replace(/[^A-Za-z0-9._-]+/g, "_");
	if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
		throw new Error(`Invalid path segment: "${value}"`);
	}
	return cleaned;
}

function pluginsRoot(agentDir: string): string {
	return path.join(agentDir, "plugins");
}

function installedIndexPath(agentDir: string): string {
	return path.join(pluginsRoot(agentDir), "installed_plugins.json");
}

function secretsDir(agentDir: string): string {
	return path.join(pluginsRoot(agentDir), "secrets");
}

function readInstalledIndex(agentDir: string): InstalledPluginsFile {
	const indexPath = installedIndexPath(agentDir);
	try {
		const raw = fs.readFileSync(indexPath, "utf-8");
		const parsed = JSON.parse(raw) as Partial<InstalledPluginsFile>;
		if (parsed && typeof parsed === "object" && parsed.plugins && typeof parsed.plugins === "object") {
			return { version: 2, plugins: parsed.plugins };
		}
	} catch {
		// Missing or unreadable index starts empty.
	}
	return { version: 2, plugins: {} };
}

function writeInstalledIndex(agentDir: string, data: InstalledPluginsFile): void {
	const root = pluginsRoot(agentDir);
	fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	const indexPath = installedIndexPath(agentDir);
	if (fs.lstatSync(indexPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
		throw new Error(`Refusing to write installed plugins index through symlink: "${indexPath}"`);
	}
	atomicWriteFileSync(indexPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

function hasNpmDependencies(pluginDir: string): boolean {
	const pkgPath = path.join(pluginDir, "package.json");
	if (!fs.existsSync(pkgPath)) return false;
	try {
		const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { dependencies?: Record<string, string> };
		return pkg.dependencies !== undefined && Object.keys(pkg.dependencies).length > 0;
	} catch {
		return false;
	}
}

function installPluginNpmDeps(pluginDir: string): void {
	if (!hasNpmDependencies(pluginDir)) return;
	execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
		cwd: pluginDir,
		stdio: "pipe",
	});
}

/**
 * Install a plugin from a marketplace directory/manifest into `<agentDir>/plugins/cache/`.
 * Enforces marketplace policy, SHA-256 verification, static validation, and `--ignore-scripts`.
 */
export async function installPluginFromMarketplace(options: InstallPluginOptions): Promise<InstallPluginResult> {
	const agentDir = options.agentDir ?? getAgentDir();
	const policy = options.policy ?? readManagedExtensionPolicy();
	const manifest = readMarketplaceManifest(options.marketplaceRoot);

	assertMarketplaceAllowed(
		{
			name: manifest.name,
			...(options.marketplaceUrl !== undefined ? { url: options.marketplaceUrl } : {}),
			...(options.marketplaceRepo !== undefined ? { repo: options.marketplaceRepo } : {}),
		},
		policy,
	);

	const { entry, resolvedName, renamedFrom } = findMarketplacePlugin(manifest, options.pluginName);
	const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-plugin-stage-"));

	try {
		switch (entry.source.kind) {
			case "directory":
				fs.cpSync(entry.source.path, stageDir, { recursive: true, dereference: false });
				break;
			case "git-subdir":
				fetchGitSubdir(entry.source, stageDir);
				break;
			case "archive":
				await fetchArchivePlugin(entry.source, stageDir, {
					marketplaceRoot: options.marketplaceRoot,
					...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
				});
				break;
		}

		const validation = validatePluginDirectory(stageDir);
		if (!validation.ok) {
			const summary = validation.issues.map((i) => `${i.file} [${i.rule}]: ${i.message}`).join("; ");
			throw new Error(`Plugin "${resolvedName}" failed static validation: ${summary}`);
		}

		const safeMarketplace = safeSegment(manifest.name);
		const safeName = safeSegment(resolvedName);
		const safeVersion = safeSegment(entry.version);
		const installPath = path.join(pluginsRoot(agentDir), "cache", safeMarketplace, safeName, safeVersion);

		fs.mkdirSync(path.dirname(installPath), { recursive: true, mode: 0o700 });
		fs.rmSync(installPath, { recursive: true, force: true });
		fs.cpSync(stageDir, installPath, { recursive: true, dereference: false });

		if (!options.skipNpmInstall) {
			installPluginNpmDeps(installPath);
		}

		const qualifiedId = `${safeName}@${safeMarketplace}`;
		const index = readInstalledIndex(agentDir);
		const previous = index.plugins[qualifiedId] ?? [];
		for (const prev of previous) {
			if (prev.installPath !== installPath && fs.existsSync(prev.installPath)) {
				fs.writeFileSync(path.join(prev.installPath, ".orphaned_at"), new Date().toISOString(), { mode: 0o600 });
			}
		}

		const record: InstalledPluginRecord = {
			id: qualifiedId,
			name: safeName,
			marketplace: safeMarketplace,
			version: safeVersion,
			scope: options.scope ?? "user",
			installPath,
			installedAt: new Date().toISOString(),
			...(renamedFrom ? { renamedFrom } : {}),
		};
		index.plugins[qualifiedId] = [record];
		writeInstalledIndex(agentDir, index);

		return { record, validation, ...(renamedFrom ? { renamedFrom } : {}) };
	} finally {
		fs.rmSync(stageDir, { recursive: true, force: true });
	}
}

export function uninstallPlugin(qualifiedId: string, agentDir: string = getAgentDir()): boolean {
	const index = readInstalledIndex(agentDir);
	const entries = index.plugins[qualifiedId];
	if (!entries || entries.length === 0) return false;
	const cacheRoot = path.resolve(pluginsRoot(agentDir), "cache");
	for (const entry of entries) {
		const resolvedInstallPath = path.resolve(entry.installPath);
		const rel = path.relative(cacheRoot, resolvedInstallPath);
		if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
			throw new Error(`Refusing to remove installPath that escapes plugin cache: "${entry.installPath}"`);
		}
		if (fs.lstatSync(resolvedInstallPath, { throwIfNoEntry: false })) {
			fs.rmSync(resolvedInstallPath, { recursive: true, force: true });
		}
	}
	delete index.plugins[qualifiedId];
	writeInstalledIndex(agentDir, index);
	return true;
}

export function listInstalledPlugins(agentDir: string = getAgentDir()): InstalledPluginRecord[] {
	const index = readInstalledIndex(agentDir);
	const records: InstalledPluginRecord[] = [];
	for (const entries of Object.values(index.plugins)) {
		for (const entry of entries) records.push(entry);
	}
	return records.sort((a, b) => a.id.localeCompare(b.id));
}

export interface PluginDetails {
	record: InstalledPluginRecord;
	validation: PluginValidationReport;
	estimatedTokens: number;
	configuredSecretKeys: string[];
}

export function getPluginDetails(qualifiedId: string, agentDir: string = getAgentDir()): PluginDetails | undefined {
	const record = listInstalledPlugins(agentDir).find(
		(entry) => entry.id === qualifiedId || entry.name === qualifiedId,
	);
	if (!record) return undefined;
	const validation = fs.existsSync(record.installPath)
		? validatePluginDirectory(record.installPath)
		: { ok: false, filesScanned: 0, hooks: [], tools: [], commands: [], calls: [], issues: [] };
	// Rough token overhead projection from declared tools + commands.
	const estimatedTokens = validation.tools.length * 140 + validation.commands.length * 40;
	const configuredSecretKeys = Object.keys(readPluginSecrets(record.id, agentDir)).sort();
	return { record, validation, estimatedTokens, configuredSecretKeys };
}

/** Remove orphaned cache versions marked with `.orphaned_at`. */
export function pruneOrphanedPlugins(agentDir: string = getAgentDir()): string[] {
	const cacheRoot = path.join(pluginsRoot(agentDir), "cache");
	if (!fs.existsSync(cacheRoot)) return [];
	const removed: string[] = [];
	for (const marketplace of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
		if (!marketplace.isDirectory()) continue;
		const mDir = path.join(cacheRoot, marketplace.name);
		for (const plugin of fs.readdirSync(mDir, { withFileTypes: true })) {
			if (!plugin.isDirectory()) continue;
			const pDir = path.join(mDir, plugin.name);
			for (const version of fs.readdirSync(pDir, { withFileTypes: true })) {
				if (!version.isDirectory()) continue;
				const vDir = path.join(pDir, version.name);
				if (fs.existsSync(path.join(vDir, ".orphaned_at"))) {
					fs.rmSync(vDir, { recursive: true, force: true });
					removed.push(vDir);
				}
			}
		}
	}
	return removed;
}

function secretFilePath(qualifiedId: string, agentDir: string): string {
	return path.join(secretsDir(agentDir), `${safeSegment(qualifiedId)}.json`);
}

/** Store a plugin `userConfig` secret with `0o600` permissions. */
export function configurePluginSecret(
	qualifiedId: string,
	key: string,
	value: string,
	agentDir: string = getAgentDir(),
): string {
	const normalizedKey = key
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9_]/g, "_");
	if (normalizedKey.length === 0) throw new Error("Plugin config key cannot be empty");
	const dir = secretsDir(agentDir);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = secretFilePath(qualifiedId, agentDir);
	const current = readPluginSecrets(qualifiedId, agentDir);
	current[normalizedKey] = value;
	if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
		throw new Error(`Refusing to write plugin secret through symlink: "${file}"`);
	}
	atomicWriteFileSync(file, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
	return `CLAUDE_PLUGIN_OPTION_${normalizedKey}`;
}

export function readPluginSecrets(qualifiedId: string, agentDir: string = getAgentDir()): Record<string, string> {
	const file = secretFilePath(qualifiedId, agentDir);
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
		const result: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === "string") result[k] = v;
		}
		return result;
	} catch {
		return {};
	}
}

/** Project stored `userConfig` secrets as `CLAUDE_PLUGIN_OPTION_<KEY>` env vars. */
export function getPluginOptionEnv(qualifiedId: string, agentDir: string = getAgentDir()): Record<string, string> {
	const secrets = readPluginSecrets(qualifiedId, agentDir);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(secrets)) {
		env[`CLAUDE_PLUGIN_OPTION_${key}`] = value;
	}
	return env;
}
