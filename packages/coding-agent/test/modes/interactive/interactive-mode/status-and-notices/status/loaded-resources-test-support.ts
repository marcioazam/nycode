// The showLoadedResources stand-in, source info and extension fixtures shared by the InteractiveMode loaded resources tests of this directory.

import { beforeAll } from "vitest";
import { Container } from "../../../../../../../tui/src/tui/container.ts";
import type { SourceInfo } from "../../../../../../src/core/resources/source-info.ts";
import type { QuietStartup } from "../../../../../../src/core/settings/settings-manager.ts";
import { initTheme } from "../../../../../../src/modes/interactive/theme/theme.ts";
import { interactiveModeMethod } from "./interactive-mode-method.ts";
import type { ExtensionFixture } from "./status-test-support.ts";

beforeAll(() => {
	initTheme("dark");
});

/** The stand-in `this` of showLoadedResources: the container the tests read, and members the real methods are bound to. */
interface LoadedResourcesHost {
	loadedResourcesContainer: Container;
	chatContainer: Container;
	[member: string]: unknown;
}

export function createShowLoadedResourcesThis(options: {
	quietStartup: QuietStartup;
	verbose?: boolean;
	toolOutputExpanded?: boolean;
	cwd?: string;
	contextFiles?: Array<{ path: string; content?: string }>;
	systemPromptSource?: { path: string };
	appendSystemPromptSources?: Array<{ path: string }>;
	extensions?: ExtensionFixture[];
	skills?: Array<{ filePath: string; name: string }>;
	skillDiagnostics?: Array<{ type: "warning" | "error" | "collision"; message: string }>;
	useRealScopeGroups?: boolean;
}) {
	const fakeThis: LoadedResourcesHost = {
		options: { verbose: options.verbose ?? false },
		toolOutputExpanded: options.toolOutputExpanded ?? false,
		loadedResourcesContainer: new Container(),
		chatContainer: new Container(),
		settingsManager: {
			getQuietStartup: () => options.quietStartup,
		},
		sessionManager: {
			getCwd: () => options.cwd ?? "/tmp/project",
		},
		session: {
			promptTemplates: [],
			extensionRunner: {
				getCommandDiagnostics: () => [],
				getShortcutDiagnostics: () => [],
			},
			resourceLoader: {
				getPathMetadata: () => new Map(),
				getAgentsFiles: () => ({ agentsFiles: options.contextFiles ?? [] }),
				getSystemPromptSource: () => options.systemPromptSource,
				getAppendSystemPromptSources: () => options.appendSystemPromptSources ?? [],
				getSkills: () => ({
					skills: options.skills ?? [],
					diagnostics: options.skillDiagnostics ?? [],
				}),
				getPrompts: () => ({ prompts: [], diagnostics: [] }),
				getExtensions: () => ({ extensions: options.extensions ?? [], errors: [], runtime: {} }),
				getThemes: () => ({ themes: [], diagnostics: [] }),
			},
		},
		formatDisplayPath: (p: string) => interactiveModeMethod("formatDisplayPath").call(fakeThis, p),
		formatExtensionDisplayPath: (p: string) => interactiveModeMethod("formatExtensionDisplayPath").call(fakeThis, p),
		formatContextPath: (p: string) => interactiveModeMethod("formatContextPath").call(fakeThis, p),
		getStartupExpansionState: () => interactiveModeMethod("getStartupExpansionState").call(fakeThis),
		shouldShowStartupDetails: () => interactiveModeMethod("shouldShowStartupDetails").call(fakeThis),
		buildScopeGroups: () => [],
		formatScopeGroups: () => "resource-list",
		isPackageSource: (sourceInfo?: SourceInfo) => interactiveModeMethod("isPackageSource").call(fakeThis, sourceInfo),
		getShortPath: (p: string, sourceInfo?: SourceInfo) =>
			interactiveModeMethod("getShortPath").call(fakeThis, p, sourceInfo),
		getCompactPathLabel: (p: string, sourceInfo?: SourceInfo) =>
			interactiveModeMethod("getCompactPathLabel").call(fakeThis, p, sourceInfo),
		getCompactPackageSourceLabel: (sourceInfo?: SourceInfo) =>
			interactiveModeMethod("getCompactPackageSourceLabel").call(fakeThis, sourceInfo),
		getCompactExtensionLabel: (p: string, sourceInfo?: SourceInfo) =>
			interactiveModeMethod("getCompactExtensionLabel").call(fakeThis, p, sourceInfo),
		getCompactDisplayPathSegments: (p: string) =>
			interactiveModeMethod("getCompactDisplayPathSegments").call(fakeThis, p),
		getCompactNonPackageExtensionLabel: (
			p: string,
			index: number,
			allPaths: Array<{ path: string; segments: string[] }>,
		) => interactiveModeMethod("getCompactNonPackageExtensionLabel").call(fakeThis, p, index, allPaths),
		getCompactExtensionLabels: (extensions: ExtensionFixture[]) =>
			interactiveModeMethod("getCompactExtensionLabels").call(fakeThis, extensions),
		formatDiagnostics: () => "diagnostics",
		getBuiltInCommandConflictDiagnostics: () => [],
	};

	if (options.useRealScopeGroups) {
		fakeThis.getScopeGroup = (sourceInfo?: SourceInfo) =>
			interactiveModeMethod("getScopeGroup").call(fakeThis, sourceInfo);
		fakeThis.buildScopeGroups = (items: Array<{ path: string; sourceInfo?: SourceInfo }>) =>
			interactiveModeMethod("buildScopeGroups").call(fakeThis, items);
		fakeThis.formatScopeGroups = (groups: unknown, formatOptions: unknown) =>
			interactiveModeMethod("formatScopeGroups").call(fakeThis, groups, formatOptions);
	}

	return fakeThis;
}

export function createSourceInfo(
	filePath: string,
	options: {
		source: string;
		scope: "user" | "project" | "temporary";
		origin: "package" | "top-level";
		baseDir?: string;
	},
): SourceInfo {
	return {
		path: filePath,
		source: options.source,
		scope: options.scope,
		origin: options.origin,
		baseDir: options.baseDir,
	};
}

export function createExtensionFixtures(): ExtensionFixture[] {
	return [
		{
			path: "/tmp/project/.nycode/extensions/answer.ts",
			sourceInfo: createSourceInfo("/tmp/project/.nycode/extensions/answer.ts", {
				source: "local",
				scope: "project",
				origin: "top-level",
				baseDir: "/tmp/project/.nycode/extensions",
			}),
		},
		{
			path: "/tmp/project/.nycode/extensions/local-index/index.ts",
			sourceInfo: createSourceInfo("/tmp/project/.nycode/extensions/local-index/index.ts", {
				source: "local",
				scope: "project",
				origin: "top-level",
				baseDir: "/tmp/project/.nycode/extensions",
			}),
		},
		{
			path: "/tmp/agent/extensions/user-index/index.ts",
			sourceInfo: createSourceInfo("/tmp/agent/extensions/user-index/index.ts", {
				source: "local",
				scope: "user",
				origin: "top-level",
				baseDir: "/tmp/agent/extensions",
			}),
		},
		{
			path: "/tmp/project/.nycode/npm/node_modules/pi-markdown-preview/extensions/index.ts",
			sourceInfo: createSourceInfo("/tmp/project/.nycode/npm/node_modules/pi-markdown-preview/extensions/index.ts", {
				source: "npm:pi-markdown-preview",
				scope: "project",
				origin: "package",
				baseDir: "/tmp/project/.nycode/npm/node_modules/pi-markdown-preview",
			}),
		},
		{
			path: "/tmp/project/.nycode/npm/node_modules/@scope/nycode-scoped/extensions/index.ts",
			sourceInfo: createSourceInfo(
				"/tmp/project/.nycode/npm/node_modules/@scope/nycode-scoped/extensions/index.ts",
				{
					source: "npm:@scope/nycode-scoped",
					scope: "project",
					origin: "package",
					baseDir: "/tmp/project/.nycode/npm/node_modules/@scope/nycode-scoped",
				},
			),
		},
		{
			path: "/tmp/project/.nycode/git/github.com/HazAT/pi-interactive-subagents/extensions/index.ts",
			sourceInfo: createSourceInfo(
				"/tmp/project/.nycode/git/github.com/HazAT/pi-interactive-subagents/extensions/index.ts",
				{
					source: "git:github.com/HazAT/pi-interactive-subagents",
					scope: "project",
					origin: "package",
					baseDir: "/tmp/project/.nycode/git/github.com/HazAT/pi-interactive-subagents",
				},
			),
		},
		{
			path: "/tmp/project/.nycode/git/github.com/HazAT/pi-interactive-subagents/extensions/subagents/index.ts",
			sourceInfo: createSourceInfo(
				"/tmp/project/.nycode/git/github.com/HazAT/pi-interactive-subagents/extensions/subagents/index.ts",
				{
					source: "git:github.com/HazAT/pi-interactive-subagents",
					scope: "project",
					origin: "package",
					baseDir: "/tmp/project/.nycode/git/github.com/HazAT/pi-interactive-subagents",
				},
			),
		},
		{
			path: "/tmp/temp/cli-extension.ts",
			sourceInfo: createSourceInfo("/tmp/temp/cli-extension.ts", {
				source: "cli",
				scope: "temporary",
				origin: "top-level",
				baseDir: "/tmp/temp",
			}),
		},
	];
}
