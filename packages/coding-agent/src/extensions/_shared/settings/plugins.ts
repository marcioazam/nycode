/**
 * Discovery for installed Claude Code plugins.
 *
 * Marketplace installs live under ~/.nycode/agent/plugins/cache/<marketplace>/<name>/
 * <version>/, with an optional .claude-plugin/plugin.json manifest, and are
 * active only when `enabledPlugins` in the settings chain says true, under the
 * bare name or the marketplace-qualified `name@marketplace`. Only an explicit
 * true enables: Claude writes the entry on install, so a cached plugin with no
 * entry is not one the user turned on. The version that loads is the one Claude's
 * installed_plugins.json records; without a usable record, the newest directory
 * not marked `.orphaned_at`, since an update leaves the old version in the cache
 * for a grace period and some directories are named by commit sha.
 * A local marketplace's `./` entry loads from the marketplace itself, as in Claude Code.
 * The persistent data directory (${CLAUDE_PLUGIN_DATA}) survives updates at
 * ~/.nycode/agent/plugins/data/<id>, id being the qualified name folded to dashes.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "../util/atomic-write.ts";
import { statToken } from "../util/stat-token.ts";
import { errorMessage, isDirectory, isRecord, realpathOr } from "../util/values.ts";
import { cliSettings } from "./cli-settings.ts";
import { userConfigDir } from "./config-dir.ts";
import { managedSettingsFile, readManagedSettings } from "./managed-settings.ts";
import { userSettingsFiles } from "./settings-chain.ts";

export interface InstalledPlugin {
	name: string;
	/** The version directory: ${CLAUDE_PLUGIN_ROOT}. */
	root: string;
	/** ${CLAUDE_PLUGIN_DATA}; may not exist yet. */
	dataDir: string;
	manifest: Record<string, unknown>;
	/** The keys `enabledPlugins` names this plugin by: `<directory>@<marketplace>`, then the
	 * bare directory, which can differ from the manifest `name`. */
	enablementKeys: { qualified: string; directory: string };
	/** Resolved `pluginConfigs[id].options` values, exposed as `${user_config.KEY}`. */
	userConfig?: Record<string, string>;
}

function readJson(file: string): Record<string, unknown> {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return {}; // no such file: nothing to read, and most callers expect that
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		// isRecord, not a hand-written object check: a manifest or settings file that is a
		// JSON array is not a config object, and every caller here reads it by key.
		return isRecord(parsed) ? parsed : {};
	} catch (error) {
		// A manifest that does not parse leaves the plugin with no components at all, and
		// settings that do not parse drop the enablement or configuration they carried.
		console.warn(`nycode-plugins: ignoring ${file}: ${errorMessage(error)}`);
		return {};
	}
}

function listDirs(dir: string): string[] {
	try {
		return fs
			.readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	} catch {
		return [];
	}
}

/** The plugin directories of a marketplace. A dot-directory is never one: Claude clones a
 * marketplace into `temp_git_*` first, and its `.git` was loaded as a plugin. */
function listPluginDirs(marketplaceDir: string): string[] {
	return listDirs(marketplaceDir).filter((name) => !name.startsWith("."));
}

const SEMVER_VERSION = /^v?(\d+(?:\.\d+)+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i;

/** One semver-like version string split for comparison: optional v prefix dropped,
 * dot-separated numeric base segments, and optional prerelease tag. Non-semver names
 * (such as commit shas) return undefined so they are ordered by directory mtime instead. */
function parseVersion(version: string): { base: number[]; pre: string | undefined } | undefined {
	const match = SEMVER_VERSION.exec(version);
	const basePart = match?.[1];
	if (basePart === undefined) return undefined;
	const base = basePart.split(".").map((segment) => Number.parseInt(segment, 10));
	return { base, pre: match?.[2] };
}

/** Semver ordering to the depth plugin cache dirs need: 1.10.0 beats 1.9.0,
 * 10.0.0 beats v2.0.0, and a release outranks its own prerelease. Semver releases
 * outrank non-semver commit-sha dirs; ties and non-semver dirs fall back to mtime
 * (newest directory) and then name for determinism. */
function compareVersions(a: string, b: string, mtimes: ReadonlyMap<string, number>): number {
	const left = parseVersion(a);
	const right = parseVersion(b);
	if (left && right) {
		for (let i = 0; i < Math.max(left.base.length, right.base.length); i++) {
			const diff = (left.base[i] ?? 0) - (right.base[i] ?? 0);
			if (diff !== 0) return diff;
		}
		if (left.pre !== right.pre) {
			if (left.pre === undefined) return 1;
			if (right.pre === undefined) return -1;
			const preDiff = left.pre.localeCompare(right.pre, "en", { numeric: true });
			if (preDiff !== 0) return preDiff;
		}
	} else if (left) {
		return 1;
	} else if (right) {
		return -1;
	}
	const mtimeDiff = (mtimes.get(a) ?? 0) - (mtimes.get(b) ?? 0);
	if (mtimeDiff !== 0) return mtimeDiff;
	return a.localeCompare(b, "en");
}

function newestVersion(pluginPath: string, versions: string[]): string | undefined {
	const mtimes = new Map<string, number>();
	for (const version of versions) {
		try {
			mtimes.set(version, fs.statSync(path.join(pluginPath, version)).mtimeMs);
		} catch {
			mtimes.set(version, 0);
		}
	}
	return [...versions].sort((a, b) => compareVersions(a, b, mtimes)).at(-1);
}

/** Claude's record of what is installed, `plugins/installed_plugins.json`: per plugin id a
 * list of installs (an object in the older layout), each with its scope and `installPath`.
 * Maps each id to its recorded directories, user scope first: enablement here is the
 * user's own, and a project or local install is another project's copy. Undefined when the
 * file is absent or unusable, which leaves the directory walk to decide. */
function readInstallIndex(): Map<string, string[]> | undefined {
	const file = path.join(userConfigDir(), "plugins", "installed_plugins.json");
	const plugins = readJson(file).plugins;
	if (!isRecord(plugins)) return undefined;
	const installs = new Map<string, string[]>();
	for (const [id, entry] of Object.entries(plugins)) {
		const recorded = (Array.isArray(entry) ? entry : [entry]).filter(
			(one): one is { scope?: unknown; installPath: string } => isRecord(one) && typeof one.installPath === "string",
		);
		recorded.sort((a, b) => Number(b.scope === "user") - Number(a.scope === "user"));
		installs.set(
			id,
			recorded.map((one) => one.installPath),
		);
	}
	return installs;
}

/** The version directory of one cached plugin that loads: a recorded install that still
 * exists and sits directly under the plugin's cache directory (the record is a file, and a
 * path into another plugin's tree would load that plugin's code under this one's name),
 * else the newest version not marked orphaned. */
function versionDir(pluginPath: string, recorded: string[] | undefined): string | undefined {
	const installed = recorded?.find(
		(dir) => path.dirname(path.resolve(dir)) === pluginPath && listDirs(pluginPath).includes(path.basename(dir)),
	);
	if (installed) return installed;
	const live = listDirs(pluginPath).filter(
		(version) => !fs.existsSync(path.join(pluginPath, version, ".orphaned_at")),
	);
	const newest = newestVersion(pluginPath, live);
	return newest === undefined ? undefined : path.join(pluginPath, newest);
}

const RESERVED_PLUGIN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** The enablement map, later files winning per key, as settings scopes merge. */
function enabledMap(settingsFiles: string[]): Record<string, boolean> {
	const merged: Record<string, boolean> = Object.create(null);
	for (const file of settingsFiles) {
		const entry = readJson(file).enabledPlugins;
		if (!isRecord(entry)) continue;
		for (const [name, value] of Object.entries(entry)) {
			if (RESERVED_PLUGIN_KEYS.has(name)) continue;
			if (typeof value === "boolean") merged[name] = value;
		}
	}
	return merged;
}

/** Copy one plugin config's `options` into `target`, coercing scalars to strings and
 * ignoring the rest, later keys winning. */
function mergeOptionValues(target: Record<string, string>, options: Record<string, unknown>): void {
	for (const [key, value] of Object.entries(options)) {
		if (RESERVED_PLUGIN_KEYS.has(key)) continue;
		if (typeof value === "string") target[key] = value;
		else if (typeof value === "number" || typeof value === "boolean") target[key] = String(value);
	}
}

/** `pluginConfigs[id].options` per plugin id, later files winning per key. */
function pluginConfigsMap(settingsFiles: string[]): Record<string, Record<string, string>> {
	const merged: Record<string, Record<string, string>> = Object.create(null);
	for (const file of settingsFiles) {
		const entry = readJson(file).pluginConfigs;
		if (!isRecord(entry)) continue;
		for (const [id, config] of Object.entries(entry)) {
			if (RESERVED_PLUGIN_KEYS.has(id) || !isRecord(config)) continue;
			const options = config.options;
			if (!isRecord(options)) continue;
			const values: Record<string, string> = Object.hasOwn(merged, id)
				? (merged[id] ?? Object.create(null))
				: Object.create(null);
			mergeOptionValues(values, options);
			merged[id] = values;
		}
	}
	return merged;
}

/** Memoized discovery per (home, extra settings files), revalidated by fingerprint. */
const pluginCache = new Map<string, { fingerprint: string; plugins: InstalledPlugin[] }>();

/** Drop every memoized discovery; the next installedPlugins call walks afresh. */
export function resetInstalledPluginsCache(): void {
	pluginCache.clear();
}

/** mtime plus size; cheap, but blind to a same-size rewrite within one timestamp tick, so
 * only directory-tree entries use it. The shared token is the one that owns the format
 * (internal/stat-token.ts); it throws where this caller wants a value for a path that is
 * simply not there, which is the catch below rather than a second copy of the format. */
function statTokenOrMissing(target: string): string {
	try {
		return statToken(target);
	} catch {
		return "missing";
	}
}

/** Content hash for the small settings files: a same-size rewrite within one
 * mtime tick (the settings-watch flake class) must still invalidate the cache. */
function contentToken(target: string): string {
	try {
		return crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex");
	} catch {
		return "missing";
	}
}

/** The root of each local marketplace in `plugins/known_marketplaces.json`: Claude records it as
 * `installLocation` for a `directory` source and for a `file` one alike. */
function localMarketplaceRoots(): Map<string, string> {
	const roots = new Map<string, string>();
	for (const [name, entry] of Object.entries(
		readJson(path.join(userConfigDir(), "plugins", "known_marketplaces.json")),
	)) {
		if (!isRecord(entry) || !isRecord(entry.source)) continue;
		const kind = entry.source.source;
		if ((kind === "directory" || kind === "file") && typeof entry.installLocation === "string")
			roots.set(name, entry.installLocation);
	}
	return roots;
}

const contains = (root: string, target: string): boolean => {
	const relative = path.relative(root, target);
	return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/** Claude Code loads a local marketplace's `./` entry from the marketplace itself, not from the copy cached at
 * install time. Undefined leaves the cache to decide (a remote source, which Claude does copy); null is a plugin
 * that does not load: the marketplace is gone or no longer lists it, or the entry leaves the marketplace directory,
 * by its path or through a link, which Claude refuses. */
function localPluginRoot(marketplaceRoot: string, directory: string): string | null | undefined {
	const plugins = readJson(path.join(marketplaceRoot, ".claude-plugin", "marketplace.json")).plugins;
	if (!Array.isArray(plugins)) return null;
	const entry: unknown = plugins.find((plugin) => isRecord(plugin) && plugin.name === directory);
	if (!isRecord(entry)) return null;
	if (typeof entry.source !== "string" || !entry.source.startsWith("./")) return undefined;
	const root = path.resolve(marketplaceRoot, entry.source);
	// Resolving links catches both a climbing path and one that leaves through a link.
	if (!contains(realpathOr(marketplaceRoot), realpathOr(root)) || !isDirectory(root)) return null;
	return root;
}

/** The directory one installed plugin loads from: its local source, else its cached version. A live cached version
 * is what says the plugin is installed at all: uninstalling leaves the source in place and only marks the cached
 * copy orphaned. */
function pluginRoot(
	cacheDir: string,
	marketplace: string,
	directory: string,
	installs: Map<string, string[]> | undefined,
	locals: Map<string, string>,
): string | undefined {
	const cached = versionDir(path.join(cacheDir, marketplace, directory), installs?.get(`${directory}@${marketplace}`));
	const local = locals.get(marketplace);
	if (cached === undefined || local === undefined) return cached;
	const fromSource = localPluginRoot(local, directory);
	return fromSource === undefined ? cached : (fromSource ?? undefined);
}

/** Content hashes for the managed policy file and any `managed-settings.d/*.json` drop-ins,
 * matching the exact files `readManagedSettings` merges so enterprise plugin policy changes
 * invalidate the memoized inventory even when user settings and the cache tree are untouched. */
function managedSettingsTokens(): string[] {
	const baseFile = managedSettingsFile();
	const tokens = [`managed:${baseFile}:${contentToken(baseFile)}`];
	const dropInDir = path.join(path.dirname(baseFile), "managed-settings.d");
	let entries: string[];
	try {
		entries = fs.readdirSync(dropInDir);
	} catch {
		return tokens;
	}
	for (const entry of entries
		.filter((name) => name.endsWith(".json") && !name.startsWith("."))
		.sort((a, b) => a.localeCompare(b, "en"))) {
		tokens.push(`managed-d:${entry}:${contentToken(path.join(dropInDir, entry))}`);
	}
	return tokens;
}

/**
 * A cheap change signature for one home's plugin config: the settings files'
 * content hashes plus the cache tree's directory names and mtimes down through each plugin's
 * version directories, and the stat token of the resolved version's manifest (which moves when Claude's install record selects another)
 * so an in-place edit of it invalidates the cache. Costs a few stats where the full
 * walk reads and parses the settings and every manifest.
 */
function pluginFingerprint(
	cacheDir: string,
	settingsFiles: string[],
	index: Map<string, string[]> | undefined,
	locals: Map<string, string>,
): string {
	const parts = [...settingsFiles.map(contentToken), ...managedSettingsTokens(), JSON.stringify([...locals])];
	for (const marketplace of listDirs(cacheDir)) {
		const marketplaceDir = path.join(cacheDir, marketplace);
		parts.push(`${marketplace}:${statTokenOrMissing(marketplaceDir)}`);
		for (const pluginDir of listPluginDirs(marketplaceDir)) {
			const pluginPath = path.join(marketplaceDir, pluginDir);
			parts.push(`${marketplace}/${pluginDir}:${statTokenOrMissing(pluginPath)}`);
			const versions = listDirs(pluginPath);
			for (const version of versions) {
				parts.push(`${marketplace}/${pluginDir}/${version}:${statTokenOrMissing(path.join(pluginPath, version))}`);
			}
			// resolvePlugin reads only the resolved version's manifest, so its stat token is
			// what an in-place edit (no directory entry changing) must move.
			const resolved = pluginRoot(cacheDir, marketplace, pluginDir, index, locals);
			if (resolved)
				parts.push(
					`${marketplace}/${pluginDir}/${resolved}/manifest:${statTokenOrMissing(path.join(resolved, ".claude-plugin", "plugin.json"))}`,
				);
		}
	}
	return parts.join("\n");
}

/**
 * Enabled plugins from the cache. Enablement is decided by the user's own
 * settings only: plugins install to the user's machine and carry code (hook
 * scripts, MCP server commands), so a checked-out repo must not be able to flip
 * which of them run. `extraSettingsFiles`, when given, are additional
 * user-controlled settings sources, not project files.
 *
 * Several extensions call this at session start and per discovery, so the walk
 * is memoized behind the fingerprint above; callers always see current data
 * because any settings edit or cache-tree change invalidates it.
 */
export function installedPlugins(home: string, extraSettingsFiles: string[] = []): InstalledPlugin[] {
	const cacheDir = path.join(userConfigDir(), "plugins", "cache");
	const settingsFiles = [...userSettingsFiles(), ...extraSettingsFiles];
	const key = [home, ...extraSettingsFiles].join("\n");
	const index = readInstallIndex();
	const locals = localMarketplaceRoots();
	const fingerprint = pluginFingerprint(cacheDir, settingsFiles, index, locals);
	const cached = pluginCache.get(key);
	if (cached?.fingerprint === fingerprint) return cached.plugins;
	const enabled = enabledMap(settingsFiles);
	const configs = pluginConfigsMap(settingsFiles);
	const plugins: InstalledPlugin[] = [];
	for (const marketplace of listDirs(cacheDir)) {
		for (const pluginDir of listPluginDirs(path.join(cacheDir, marketplace))) {
			const plugin = resolvePlugin(cacheDir, marketplace, pluginDir, enabled, configs, index, locals);
			if (plugin) plugins.push(plugin);
		}
	}
	pluginCache.set(key, { fingerprint, plugins });
	return plugins;
}

/** The plugins a managed `enabledPlugins` entry force-enables. Claude exempts their
 * hooks from `allowManagedHooksOnly`: an administrator who turned a plugin on meant its
 * hooks to run. Keys are matched the way pluginEnabled matches them, by the qualified
 * `name@marketplace` or the bare directory name, so the two cannot drift apart. */
export function managedForceEnabled(plugins: InstalledPlugin[]): InstalledPlugin[] {
	const managed = readManagedSettings().enabledPlugins;
	return plugins.filter(
		(plugin) => enablementEntry(managed, plugin.enablementKeys.qualified, plugin.enablementKeys.directory) === true,
	);
}

/** The value an `enabledPlugins` object holds for one plugin: its qualified key first,
 * then its bare directory. */
function enablementEntry(entries: unknown, qualified: string, directory: string): unknown {
	if (!isRecord(entries)) return undefined;
	if (Object.hasOwn(entries, qualified)) return entries[qualified];
	return Object.hasOwn(entries, directory) ? entries[directory] : undefined;
}

/** The plugin's effective enablement per Claude's precedence: a managed
 * enabledPlugins entry force-enables or blocks, then the user's setting, then the
 * manifest's defaultEnabled, which defaults to true ("starts in an enabled state
 * when the user has not set one"). */
function pluginEnabled(
	qualified: string,
	pluginDir: string,
	enabled: Record<string, boolean>,
	manifest: Record<string, unknown>,
): boolean {
	const managedState = enablementEntry(readManagedSettings().enabledPlugins, qualified, pluginDir);
	if (typeof managedState === "boolean") return managedState;
	const userState = enabled[qualified] ?? enabled[pluginDir];
	if (typeof userState === "boolean") return userState;
	return manifest.defaultEnabled !== false;
}

/** What decided a plugin's enablement, highest precedence first. */
export type EnablementSource = "managed" | "flag" | "user" | "default";

export interface PluginState {
	/** `name@marketplace`, the key `/claude-plugins` writes. */
	qualified: string;
	enabled: boolean;
	decidedBy: EnablementSource;
}

/** Every cached plugin with a loadable version, enabled or not, and the source that decided it (pluginEnabled's
 * precedence). For `/claude-plugins`: a toggle saved to the user file has no effect under managed or flag. */
export function pluginStates(): PluginState[] {
	const cacheDir = path.join(userConfigDir(), "plugins", "cache");
	const index = readInstallIndex();
	const locals = localMarketplaceRoots();
	const cli = cliSettings();
	const user = cli.sources.has("user") ? enabledMap([path.join(userConfigDir(), "settings.json")]) : {};
	const flag = cli.settingsFile === undefined ? {} : enabledMap([cli.settingsFile]);
	const managed = readManagedSettings().enabledPlugins;
	const states: PluginState[] = [];
	for (const marketplace of listDirs(cacheDir)) {
		for (const pluginDir of listPluginDirs(path.join(cacheDir, marketplace))) {
			const root = pluginRoot(cacheDir, marketplace, pluginDir, index, locals);
			if (!root) continue;
			const qualified = `${pluginDir}@${marketplace}`;
			const decide = (decidedBy: EnablementSource, value: unknown) =>
				typeof value === "boolean" ? { qualified, enabled: value, decidedBy } : undefined;
			const manifest = readJson(path.join(root, ".claude-plugin", "plugin.json"));
			states.push(
				decide("managed", enablementEntry(managed, qualified, pluginDir)) ??
					decide("flag", flag[qualified]) ??
					decide("user", user[qualified]) ??
					decide("flag", flag[pluginDir]) ??
					decide("user", user[pluginDir]) ?? {
						qualified,
						enabled: manifest.defaultEnabled !== false,
						decidedBy: "default",
					},
			);
		}
	}
	return states;
}

/** Saves one plugin's enablement in the user settings.json, atomically and keeping every other key. Throws when the
 * file does not parse: rewriting it would drop what it holds. */
export function setPluginEnabled(qualified: string, enabled: boolean): void {
	const file = path.join(userConfigDir(), "settings.json");
	let settings: Record<string, unknown> = {};
	if (fs.existsSync(file)) {
		const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
		if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object`);
		settings = parsed;
	}
	const current = isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
	settings.enabledPlugins = { ...current, [qualified]: enabled };
	fs.mkdirSync(path.dirname(file), { recursive: true });
	atomicWriteFile(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/** Resolve one cached plugin directory into an enabled InstalledPlugin, or null to skip
 * it: turned off by managed/user settings or defaultEnabled, or no version yet. */
function resolvePlugin(
	cacheDir: string,
	marketplace: string,
	pluginDir: string,
	enabled: Record<string, boolean>,
	configs: Record<string, Record<string, string>>,
	installs: Map<string, string[]> | undefined,
	locals: Map<string, string>,
): InstalledPlugin | null {
	const qualified = `${pluginDir}@${marketplace}`;
	const root = pluginRoot(cacheDir, marketplace, pluginDir, installs, locals);
	if (!root) return null;
	const manifest = readJson(path.join(root, ".claude-plugin", "plugin.json"));
	if (!pluginEnabled(qualified, pluginDir, enabled, manifest)) return null;
	const name = typeof manifest.name === "string" && manifest.name.length > 0 ? manifest.name : pluginDir;
	// Claude: "{id} is the plugin identifier with characters outside a-z, A-Z, 0-9,
	// _, and - replaced by -", one dash per character, underscores kept.
	const id = qualified.replace(/[^A-Za-z0-9_-]/g, "-");
	const ownConfig = (k: string): Record<string, string> | undefined =>
		Object.hasOwn(configs, k) ? configs[k] : undefined;
	const userConfig = ownConfig(qualified) ?? ownConfig(pluginDir) ?? ownConfig(name);
	return {
		name,
		root,
		dataDir: path.join(userConfigDir(), "plugins", "data", id),
		manifest,
		enablementKeys: { qualified, directory: pluginDir },
		...(userConfig ? { userConfig } : {}),
	};
}

/** A plugin component path, resolved inside the plugin root. Claude "rejects a component
 * path that resolves outside the plugin root, such as `../shared-utils`", so an escaping
 * entry yields undefined and its caller skips that component. The check is lexical, which
 * is the rule as documented: a plugin's own root may itself be a symlink (link mode). */
export function pluginComponentPath(
	plugin: Pick<InstalledPlugin, "name" | "root">,
	declared: string,
): string | undefined {
	const resolved = path.resolve(plugin.root, declared);
	const inside = path.relative(plugin.root, resolved);
	if (inside !== "" && (inside.startsWith(`..${path.sep}`) || inside === ".." || path.isAbsolute(inside))) {
		console.warn(
			`nycode-plugins: plugin ${plugin.name} declares the component path "${declared}", which resolves outside its root; ignoring it`,
		);
		return undefined;
	}
	return resolved;
}

/** The two plugin path variables, textually substituted into plugin-shipped
 * config (hook commands, MCP server definitions, command bodies). A caller
 * substituting into text that is still raw JSON must pass an escapeValue that
 * JSON-escapes: a Windows root (C:\Users\...) inserted verbatim injects invalid
 * escape sequences and the subsequent parse throws. */
export function substitutePluginVars(
	value: string,
	plugin: InstalledPlugin,
	escapeValue: (substituted: string) => string = (substituted) => substituted,
): string {
	return (
		value
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is a literal, not a template
			.replaceAll("${CLAUDE_PLUGIN_ROOT}", escapeValue(plugin.root))
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is a literal, not a template
			.replaceAll("${CLAUDE_PLUGIN_DATA}", escapeValue(plugin.dataDir))
			.replace(/\$\{user_config\.(\w+)\}/g, (_, key: string) => {
				const value =
					plugin.userConfig !== undefined && Object.hasOwn(plugin.userConfig, key)
						? (plugin.userConfig[key] ?? "")
						: "";
				return escapeValue(value);
			})
	);
}
