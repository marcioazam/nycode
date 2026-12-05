/**
 * Extension loader - loads TypeScript extension modules using jiti.
 *
 */

import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { createJiti } from "jiti";
import { CONFIG_DIR_NAME, getAgentDir, isBunBinary, isBundledNode } from "../../config.ts";
import { canonicalizePath, pathsEqual, resolvePath } from "../../fs/paths.ts";
import { createEventBus, type EventBus } from "../event-bus.ts";
import { time } from "../lifecycle/timings.ts";
import { McpServerRegistry } from "../mcp/mcp-servers.ts";
import { createSyntheticSourceInfo, getSyntheticPathSource, isSyntheticPath } from "../resources/source-info.ts";
import {
	filterExtensionsByManagedPolicy,
	readManagedExtensionPolicy,
	resolveThirdPartyIsolationMode,
} from "./isolation/policy.ts";
import { createExtensionOrigin } from "./isolation/tiers.ts";
import { loadIsolatedExtension, type WorkerOpInterceptor } from "./isolation/worker-host.ts";
import { discoverExtensionsInDir, resolveExtensionEntries } from "./loading/discovery.ts";
import { createExtensionAPI } from "./loading/extension-api.ts";
import type {
	Extension,
	ExtensionFactory,
	ExtensionOriginSource,
	ExtensionRuntime,
	ExtensionTier,
	LoadExtensionsResult,
	ManagedExtensionPolicy,
} from "./types.ts";

const require = createRequire(import.meta.url);

const isNodeSeaBinary =
	("sea" in process.features && process.features.sea === true) ||
	process.getBuiltinModule("node:sea")?.isSea() === true;
const isTypeScriptSourceRuntime = !isBunBinary && path.extname(fileURLToPath(import.meta.url)) === ".ts";
const usesEmbeddedModules = isBunBinary || isNodeSeaBinary || isBundledNode;

let createJitiPromise: Promise<typeof createJiti> | undefined;

function getCreateJiti(): Promise<typeof createJiti> {
	createJitiPromise ??= (
		usesEmbeddedModules ? import("./module-loading/jiti-static-loader.ts") : import("./module-loading/jiti-loader.ts")
	).then((module) => module.createJiti);
	return createJitiPromise;
}

let virtualModulesPromise: Promise<Record<string, unknown>> | undefined;

function getVirtualModules(): Promise<Record<string, unknown>> {
	virtualModulesPromise ??= import("./module-loading/virtual-modules.ts").then((module) => module.VIRTUAL_MODULES);
	return virtualModulesPromise;
}

/**
 * Get aliases for jiti (used in built Node.js mode).
 * In compiled binary mode, virtualModules is used instead.
 */
let _aliases: Record<string, string> | null = null;

function getAliases(): Record<string, string> {
	if (_aliases) return _aliases;

	const __dirname = path.dirname(fileURLToPath(import.meta.url));
	const packageIndex = path.resolve(__dirname, "../..", "index.js");

	const typeboxEntry = require.resolve("typebox");
	const typeboxCompileEntry = require.resolve("typebox/compile");
	const typeboxValueEntry = require.resolve("typebox/value");

	const packagesRoot = path.resolve(__dirname, "../../../../");
	const resolveWorkspaceOrImport = (workspaceRelativePath: string, specifier: string): string => {
		const workspacePath = path.join(packagesRoot, workspaceRelativePath);
		if (fs.existsSync(workspacePath)) {
			return workspacePath;
		}
		return fileURLToPath(import.meta.resolve(specifier));
	};

	const nycodeCodingAgentEntry = packageIndex;
	const nycodeAgentCoreEntry = resolveWorkspaceOrImport("agent/dist/index.js", "@nycode/agent-core");
	const nycodeTuiEntry = resolveWorkspaceOrImport("tui/dist/index.js", "@nycode/tui");
	// Extensions resolve the nycode-ai root to the extension view: the compat
	// entrypoint (a strict superset of the core entrypoint) plus TypeBox's Type,
	// Static and TSchema, so extensions using the old global API and nycode-ai's
	// former TypeBox re-exports keep working.
	const nycodeAiCompatEntry = path.resolve(__dirname, "nycode-ai-extension-view.js");
	const nycodeAiModelsEntry = resolveWorkspaceOrImport("ai/dist/models.js", "@nycode/ai/models");
	const nycodeAiOauthEntry = resolveWorkspaceOrImport("ai/dist/oauth.js", "@nycode/ai/oauth");
	const nycodeAiProvidersEntry = resolveWorkspaceOrImport("ai/dist/providers/all.js", "@nycode/ai/providers/all");

	_aliases = {
		"@nycode/coding-agent": nycodeCodingAgentEntry,
		"@nycode/agent-core": nycodeAgentCoreEntry,
		"@nycode/tui": nycodeTuiEntry,
		"@nycode/ai/providers/all": nycodeAiProvidersEntry,
		"@nycode/ai/compat": nycodeAiCompatEntry,
		"@nycode/ai/models": nycodeAiModelsEntry,
		"@nycode/ai/oauth": nycodeAiOauthEntry,
		"@nycode/ai": nycodeAiCompatEntry,
		typebox: typeboxEntry,
		"typebox/compile": typeboxCompileEntry,
		"typebox/value": typeboxValueEntry,
		"@sinclair/typebox": typeboxEntry,
		"@sinclair/typebox/compile": typeboxCompileEntry,
		"@sinclair/typebox/value": typeboxValueEntry,
	};

	return _aliases;
}

let extensionCacheCwd: string | undefined;
let extensionCacheGeneration = 0;
const extensionCache = new Map<string, ExtensionFactory>();

interface ExtensionCacheToken {
	cwd: string;
	generation: number;
}

export function clearExtensionCache(): void {
	extensionCache.clear();
	extensionCacheCwd = undefined;
	extensionCacheGeneration++;
}

function useExtensionCacheCwd(cwd: string): ExtensionCacheToken {
	const resolvedCwd = resolvePath(cwd);
	if (extensionCacheCwd !== undefined && !pathsEqual(extensionCacheCwd, resolvedCwd)) {
		clearExtensionCache();
	}
	extensionCacheCwd = resolvedCwd;
	return { cwd: resolvedCwd, generation: extensionCacheGeneration };
}

/**
 * Create a runtime with throwing stubs for action methods.
 * Runner.bindCore() replaces these with real implementations.
 */
export function createExtensionRuntime(): ExtensionRuntime {
	const notInitialized = () => {
		throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
	};
	const state: { staleMessage?: string } = {};
	const eventBusUnsubscribers = new Set<() => void>();
	const assertActive = () => {
		if (state.staleMessage) {
			throw new Error(state.staleMessage);
		}
	};

	const runtime: ExtensionRuntime = {
		sendMessage: notInitialized,
		sendUserMessage: notInitialized,
		appendEntry: notInitialized,
		appendUsage: notInitialized,
		setSessionName: notInitialized,
		getSessionName: notInitialized,
		setLabel: notInitialized,
		getActiveTools: notInitialized,
		getAllTools: notInitialized,
		getSettings: notInitialized,
		setActiveTools: notInitialized,
		// registerTool() is valid during extension load; refresh is only needed post-bind.
		refreshTools: () => {},
		getCommands: notInitialized,
		setModel: () => Promise.reject(new Error("Extension runtime not initialized")),
		getThinkingLevel: notInitialized,
		setThinkingLevel: notInitialized,
		flagValues: new Map(),
		pendingProviderRegistrations: [],
		pendingNativeProviderRegistrations: [],
		mcpServers: new McpServerRegistry(),
		pendingVirtualModelRegistrations: [],
		createContext: notInitialized,
		assertActive,
		invalidate: (message) => {
			if (state.staleMessage) return;
			state.staleMessage =
				message ??
				"This extension ctx is stale after session replacement or reload. Do not use a captured Nycode or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().";
			for (const unsubscribe of eventBusUnsubscribers) unsubscribe();
			eventBusUnsubscribers.clear();
		},
		trackEventBusSubscription: (unsubscribe) => {
			let active = true;
			const trackedUnsubscribe = () => {
				if (!active) return;
				active = false;
				eventBusUnsubscribers.delete(trackedUnsubscribe);
				unsubscribe();
			};
			eventBusUnsubscribers.add(trackedUnsubscribe);
			return trackedUnsubscribe;
		},
		// Nothing can show an error yet. The runner replaces this when it is created.
		reportError: () => {},
		// Pre-bind: queue registrations so bindCore() can flush them once the
		// model registry is available. bindCore() replaces both with direct calls.
		registerProvider: (name, config, extensionPath = "<unknown>") => {
			runtime.pendingProviderRegistrations.push({ name, config, extensionPath });
		},
		registerNativeProvider: (provider, extensionPath = "<unknown>") => {
			runtime.pendingNativeProviderRegistrations.push({ provider, extensionPath });
		},
		unregisterProvider: (name) => {
			runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter((r) => r.name !== name);
			runtime.pendingNativeProviderRegistrations = runtime.pendingNativeProviderRegistrations.filter(
				(r) => r.provider.id !== name,
			);
		},
		registerVirtualModel: (definition, extensionPath = "<unknown>") => {
			runtime.pendingVirtualModelRegistrations.push({ definition, extensionPath });
		},
		unregisterVirtualModel: (provider, id) => {
			runtime.pendingVirtualModelRegistrations = runtime.pendingVirtualModelRegistrations.filter(
				({ definition }) => definition.provider !== provider || definition.id !== id,
			);
		},
	};

	return runtime;
}

function isCurrentCacheToken(cacheToken: ExtensionCacheToken | undefined): cacheToken is ExtensionCacheToken {
	return (
		cacheToken !== undefined &&
		extensionCacheCwd === cacheToken.cwd &&
		extensionCacheGeneration === cacheToken.generation
	);
}

async function loadExtensionModule(extensionPath: string, cacheToken?: ExtensionCacheToken) {
	if (isCurrentCacheToken(cacheToken)) {
		const cachedFactory = extensionCache.get(extensionPath);
		if (cachedFactory) {
			return cachedFactory;
		}
	}

	const createJitiImpl = await getCreateJiti();
	// Compiled binaries and the bundled Node distribution use embedded modules.
	// Source TypeScript reuses host modules and root tsconfig paths. Unbundled
	// Node builds use dist aliases and do not need the bundled virtual modules.
	const resolutionOptions = usesEmbeddedModules
		? { virtualModules: await getVirtualModules(), tryNative: false }
		: isTypeScriptSourceRuntime
			? { virtualModules: await getVirtualModules(), tsconfigPaths: true }
			: { alias: getAliases() };
	const jiti = createJitiImpl(import.meta.url, {
		moduleCache: false,
		...resolutionOptions,
	});

	const module = await jiti.import(canonicalizePath(extensionPath), { default: true });
	const factory = module as ExtensionFactory;
	if (typeof factory !== "function") {
		return undefined;
	}
	if (isCurrentCacheToken(cacheToken)) {
		extensionCache.set(extensionPath, factory);
	}
	return factory;
}

export interface ExtensionLoadMetadata {
	tier?: ExtensionTier;
	source?: ExtensionOriginSource;
	isolated?: boolean;
	onOpCall?: WorkerOpInterceptor | undefined;
}

/**
 * Create an Extension object with empty collections.
 */
function createExtension(extensionPath: string, resolvedPath: string, metadata?: ExtensionLoadMetadata): Extension {
	const source = getSyntheticPathSource(extensionPath) ?? "local";
	const baseDir = isSyntheticPath(extensionPath) ? undefined : path.dirname(resolvedPath);
	const tier = metadata?.tier;
	const origin =
		metadata?.tier !== undefined || metadata?.source !== undefined
			? createExtensionOrigin({
					extensionId: extensionPath,
					tier: metadata.tier ?? (extensionPath.startsWith("builtin:") ? "builtin" : "user"),
					source: metadata.source ?? (extensionPath.startsWith("builtin:") ? "builtin" : "user"),
					isolated: metadata.isolated === true,
				})
			: undefined;

	return {
		path: extensionPath,
		resolvedPath,
		...(tier !== undefined ? { tier } : {}),
		...(origin !== undefined ? { origin } : {}),
		sourceInfo: createSyntheticSourceInfo(extensionPath, { source, ...(baseDir === undefined ? {} : { baseDir }) }),
		handlers: new Map(),
		tools: new Map(),
		messageRenderers: new Map(),
		entryRenderers: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
	};
}

async function initializeExtension(
	factory: ExtensionFactory,
	extensionPath: string,
	resolvedPath: string,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	metadata?: ExtensionLoadMetadata,
): Promise<Extension> {
	const extension = createExtension(extensionPath, resolvedPath, metadata);
	const load = createExtensionAPI(extension, runtime, cwd, eventBus);
	try {
		await factory(load.api);
		load.commit();
	} catch (error) {
		load.discard();
		throw error;
	}
	time(`${extensionPath} factory`, "extensions");
	return extension;
}

async function loadExtension(
	extensionPath: string,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	cacheToken?: ExtensionCacheToken,
	metadata?: ExtensionLoadMetadata,
): Promise<{ extension: Extension | null; error: string | null }> {
	const resolvedPath = resolvePath(extensionPath, cwd, { normalizeUnicodeSpaces: true });

	try {
		if (metadata?.isolated === true) {
			const extension = await loadIsolatedExtension({
				extensionPath,
				resolvedPath,
				source: metadata.source ?? "marketplace",
				tier: metadata.tier ?? "user",
				runtime,
				onOpCall: metadata.onOpCall,
			});
			return { extension, error: null };
		}

		const factory = await loadExtensionModule(resolvedPath, cacheToken);
		time(`${extensionPath} module import`, "extensions");
		if (!factory) {
			return { extension: null, error: `Extension does not export a valid factory function: ${extensionPath}` };
		}

		const extension = await initializeExtension(
			factory,
			extensionPath,
			resolvedPath,
			cwd,
			eventBus,
			runtime,
			metadata,
		);

		return { extension, error: null };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return { extension: null, error: `Failed to load extension: ${message}` };
	}
}

/**
 * Create an Extension from an inline factory function.
 */
export async function loadExtensionFromFactory(
	factory: ExtensionFactory,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	extensionPath = "<inline>",
	metadata?: ExtensionLoadMetadata,
): Promise<Extension> {
	const resolvedCwd = resolvePath(cwd);
	return initializeExtension(factory, extensionPath, extensionPath, resolvedCwd, eventBus, runtime, metadata);
}

/**
 * Load extensions from paths.
 */
async function loadExtensionsInternal(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
	useCache = false,
): Promise<LoadExtensionsResult> {
	const extensions: Extension[] = [];
	const errors: Array<{ path: string; error: string }> = [];
	const warnings: Array<{ path: string; warning: string }> = [];
	const cacheToken = useCache ? useExtensionCacheCwd(cwd) : undefined;
	const resolvedCwd = cacheToken?.cwd ?? resolvePath(cwd);
	const resolvedEventBus = eventBus ?? createEventBus();
	const resolvedRuntime = runtime ?? createExtensionRuntime();

	for (const extPath of paths) {
		const { extension, error } = await loadExtension(
			extPath,
			resolvedCwd,
			resolvedEventBus,
			resolvedRuntime,
			cacheToken,
		);

		if (error) {
			errors.push({ path: extPath, error });
			continue;
		}

		if (extension) {
			extensions.push(extension);
		}
	}

	return {
		extensions,
		errors,
		warnings,
		runtime: resolvedRuntime,
	};
}

export async function loadExtensions(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
	return loadExtensionsInternal(paths, cwd, eventBus, runtime);
}

export async function loadExtensionsCached(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
	return loadExtensionsInternal(paths, cwd, eventBus, runtime, true);
}

export interface DiscoverExtensionsOptions {
	policy?: ManagedExtensionPolicy | undefined;
	sandboxThirdParty?: boolean | undefined;
	onOpCall?: WorkerOpInterceptor | undefined;
}

/**
 * Discover and load extensions from standard locations.
 */
export async function discoverAndLoadExtensions(
	configuredPaths: string[],
	cwd: string,
	agentDir: string = getAgentDir(),
	eventBus?: EventBus,
	options?: DiscoverExtensionsOptions,
): Promise<LoadExtensionsResult> {
	const resolvedCwd = resolvePath(cwd);
	const resolvedAgentDir = resolvePath(agentDir);
	const candidates: Array<{ path: string; source: ExtensionOriginSource }> = [];
	const warnings: Array<{ path: string; warning: string }> = [];
	const seen = new Set<string>();

	const addPaths = (paths: string[], source: ExtensionOriginSource) => {
		for (const p of paths) {
			const resolved = path.resolve(p);
			if (!seen.has(resolved)) {
				seen.add(resolved);
				candidates.push({ path: p, source });
			}
		}
	};

	// 1. Project-local extensions: cwd/${CONFIG_DIR_NAME}/extensions/
	const localExtDir = path.join(resolvedCwd, CONFIG_DIR_NAME, "extensions");
	addPaths(discoverExtensionsInDir(localExtDir, warnings), "project");

	// 2. Global extensions: agentDir/extensions/
	const globalExtDir = path.join(resolvedAgentDir, "extensions");
	addPaths(discoverExtensionsInDir(globalExtDir, warnings), "user");

	// 3. Explicitly configured paths
	for (const p of configuredPaths) {
		const resolved = resolvePath(p, resolvedCwd, { normalizeUnicodeSpaces: true });
		if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
			const entries = resolveExtensionEntries(resolved);
			if (entries) {
				addPaths(entries, "user");
				continue;
			}
			addPaths(discoverExtensionsInDir(resolved, warnings), "user");
			continue;
		}

		addPaths([resolved], "user");
	}

	const policy = options?.policy ?? readManagedExtensionPolicy();
	const { allowed, stripped } = filterExtensionsByManagedPolicy(candidates, policy);
	const isolationMode = resolveThirdPartyIsolationMode(policy);
	const isolateProject = options?.sandboxThirdParty === true && isolationMode === "worker";

	const extensions: Extension[] = [];
	const errors: Array<{ path: string; error: string }> = [];
	for (const item of stripped) {
		warnings.push({ path: item.path, warning: "Extension stripped by managed policy (allowManagedModsOnly)" });
	}
	const resolvedEventBus = eventBus ?? createEventBus();
	const resolvedRuntime = createExtensionRuntime();

	for (const item of allowed) {
		const isolated =
			item.source === "marketplace" ? isolationMode === "worker" : item.source === "project" && isolateProject;
		const { extension, error } = await loadExtension(
			item.path,
			resolvedCwd,
			resolvedEventBus,
			resolvedRuntime,
			undefined,
			{
				source: item.source,
				tier: "user",
				isolated,
				onOpCall: options?.onOpCall,
			},
		);
		if (error) {
			errors.push({ path: item.path, error });
			continue;
		}
		if (extension) {
			extensions.push(extension);
		}
	}

	return {
		extensions,
		errors,
		warnings,
		runtime: resolvedRuntime,
	};
}
