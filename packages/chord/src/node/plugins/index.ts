// Chord v2's plugins component (`@nycode/chord/plugins`; slices 7c, 12): plugin directories and single-file
// plugins found, built into scripts checked against the app's API, evaluated, loaded and reloaded per plugin, watched,
// rolled out and installed, and a plugin tested alone. Node-only (`fs`, esbuild, `vm`); esbuild is an optional peer
// dependency, imported only here. `esbuildBuild` is esbuild's `build`, counted: an app that loads Chord builds through
// it, since Chord stops esbuild's one service of the process once idle.

export { esbuildBuild } from "../esbuild.ts";
export {
	type AppliedChanges,
	type Built,
	createPlugins,
	type KindDefinition,
	type Plugins,
	type PluginsError,
	type PluginsOptions,
	type RolloutHost,
	type RolloutResult,
	type RolloutStep,
} from "./plugins.ts";
export {
	createPluginRuntime,
	PluginError,
	type PluginRuntime,
	type PluginScript,
	type RuntimeLoad,
} from "./runtime.ts";
export type { BaseInputs } from "./scripts/base-inputs.ts";
export { type AppApi, type BuildInput, type BuildOptions, type BuiltFacet, buildFacet } from "./scripts/build.ts";
export {
	type BuiltScript,
	type EvaluateOptions,
	evaluateFacet,
	type HostPackages,
	pluginFile,
} from "./scripts/evaluate.ts";
export { mapStack } from "./scripts/stack.ts";
export {
	type Discovery,
	type DiscoveryOptions,
	type DiscoveryProblem,
	discoverPlugins,
	type Plugin,
	type PluginRoot,
} from "./sources/discover.ts";
export {
	type InstallOptions,
	type InstallPluginOptions,
	installDependencies,
	installPlugin,
	type PluginSource,
} from "./sources/install.ts";
export type { PluginsState } from "./sources/watcher.ts";
export { type TestedPlugin, type TestPluginOptions, testPlugin } from "./testing.ts";
