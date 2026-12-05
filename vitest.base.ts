import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const AMBIENT_PROXY_ENV_NAMES = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"ALL_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"all_proxy",
	"no_proxy",
	"NODE_USE_ENV_PROXY",
] as const;

export function scrubAmbientTestProxyEnv(env: NodeJS.ProcessEnv = process.env): void {
	if (env.NYCODE_TEST_LIVE) return;
	for (const key of AMBIENT_PROXY_ENV_NAMES) {
		delete env[key];
	}
}

scrubAmbientTestProxyEnv();

export const workspaceSourcePaths = {
	chordIndex: fileURLToPath(new URL("./packages/chord/src/index.ts", import.meta.url)),
	chordContext: fileURLToPath(new URL("./packages/chord/src/context/index.ts", import.meta.url)),
	chordDelta: fileURLToPath(new URL("./packages/chord/src/delta/index.ts", import.meta.url)),
	chordJson: fileURLToPath(new URL("./packages/chord/src/json.ts", import.meta.url)),
	chordWatch: fileURLToPath(new URL("./packages/chord/src/watch.ts", import.meta.url)),
	chordOutput: fileURLToPath(new URL("./packages/chord/src/output.ts", import.meta.url)),
	chordSqlite: fileURLToPath(new URL("./packages/chord/src/sqlite/index.ts", import.meta.url)),
	chordSqliteNode: fileURLToPath(new URL("./packages/chord/src/sqlite/node.ts", import.meta.url)),
	chordSqliteCloudflare: fileURLToPath(new URL("./packages/chord/src/sqlite/cloudflare.ts", import.meta.url)),
	chordTelemetrySqlite: fileURLToPath(new URL("./packages/chord/src/telemetry-sqlite/index.ts", import.meta.url)),
	chordHttp: fileURLToPath(new URL("./packages/chord/src/node/http/index.ts", import.meta.url)),
	chordWorkers: fileURLToPath(new URL("./packages/chord/src/node/workers/index.ts", import.meta.url)),
	chordPlugins: fileURLToPath(new URL("./packages/chord/src/node/plugins/index.ts", import.meta.url)),
	chordPluginsRuntime: fileURLToPath(new URL("./packages/chord/src/node/plugins/runtime.ts", import.meta.url)),
	chordApp: fileURLToPath(new URL("./packages/chord/src/node/app/index.ts", import.meta.url)),
	chordWeb: fileURLToPath(new URL("./packages/chord/src/web/index.ts", import.meta.url)),
	chordSurfaces: fileURLToPath(new URL("./packages/chord/src/node/surfaces/index.ts", import.meta.url)),
	chordReact: fileURLToPath(new URL("./packages/chord/src/react/index.ts", import.meta.url)),
	chordTui: fileURLToPath(new URL("./packages/chord/src/tui/index.ts", import.meta.url)),
	chordTuiLauncher: fileURLToPath(new URL("./packages/chord/src/node/tui/index.ts", import.meta.url)),
	telemetryIndex: fileURLToPath(new URL("./packages/telemetry/src/index.ts", import.meta.url)),
	telemetryRender: fileURLToPath(new URL("./packages/telemetry/src/render.ts", import.meta.url)),
	telemetryTesting: fileURLToPath(new URL("./packages/telemetry/src/testing/index.ts", import.meta.url)),
	schemaIndex: fileURLToPath(new URL("./packages/schema/src/index.ts", import.meta.url)),
	schemaFormats: fileURLToPath(new URL("./packages/schema/src/formats/index.ts", import.meta.url)),
	envIndex: fileURLToPath(new URL("./packages/env/src/index.ts", import.meta.url)),
	mcpIndex: fileURLToPath(new URL("./packages/mcp/src/index.ts", import.meta.url)),
	mcpConfigSchema: fileURLToPath(new URL("./packages/mcp/src/config-schema.ts", import.meta.url)),
	mcpOAuth: fileURLToPath(new URL("./packages/mcp/src/oauth/index.ts", import.meta.url)),
	mcpTesting: fileURLToPath(new URL("./packages/mcp/src/testing/index.ts", import.meta.url)),
	aiIndex: fileURLToPath(new URL("./packages/ai/src/index.ts", import.meta.url)),
	aiCompat: fileURLToPath(new URL("./packages/ai/src/compat.ts", import.meta.url)),
	aiModels: fileURLToPath(new URL("./packages/ai/src/models/models.ts", import.meta.url)),
	aiOAuth: fileURLToPath(new URL("./packages/ai/src/oauth.ts", import.meta.url)),
	aiApi: fileURLToPath(new URL("./packages/ai/src/api", import.meta.url)),
	aiProviders: fileURLToPath(new URL("./packages/ai/src/providers", import.meta.url)),
	aiUtils: fileURLToPath(new URL("./packages/ai/src/utils", import.meta.url)),
	agentIndex: fileURLToPath(new URL("./packages/agent/src/index.ts", import.meta.url)),
	codemodeIndex: fileURLToPath(new URL("./packages/codemode/src/index.ts", import.meta.url)),
	codemodeDeclarations: fileURLToPath(new URL("./packages/codemode/src/declarations.ts", import.meta.url)),
	codemodeSource: fileURLToPath(new URL("./packages/codemode/src/source.ts", import.meta.url)),
	codingAgentIndex: fileURLToPath(new URL("./packages/coding-agent/src/index.ts", import.meta.url)),
	tuiIndex: fileURLToPath(new URL("./packages/tui/src/index.ts", import.meta.url)),
} as const;

/**
 * Aliases for the `@nycode/ai` subpaths whose source lives in a topic subdirectory (`./utils/retry` is
 * `src/utils/retry/retry.ts`). The package's `exports` map owns that mapping: `./dist/<path>.js` is `src/<path>.ts`.
 */
const aiManifest: { exports: Record<string, { import: string }> } = JSON.parse(
	readFileSync(new URL("./packages/ai/package.json", import.meta.url), "utf8"),
);
const aiGroupedSubpathAliases = Object.entries(aiManifest.exports)
	.filter(([subpath]) => /^\.\/(?:api|utils|providers)\/[^*]+$/.test(subpath) || /^\.\/[^*/]+$/.test(subpath))
	.map(([subpath, target]) => ({
		find: `@nycode/ai/${subpath.slice(2)}`,
		replacement: fileURLToPath(
			new URL(target.import.replace(/^\.\/dist\/(.+)\.js$/, "./packages/ai/src/$1.ts"), import.meta.url),
		),
	}));

export default defineConfig({
	resolve: {
		alias: [
			{ find: /^@nycode\/chord$/, replacement: workspaceSourcePaths.chordIndex },
			{ find: /^@nycode\/chord\/context$/, replacement: workspaceSourcePaths.chordContext },
			{ find: /^@nycode\/chord\/delta$/, replacement: workspaceSourcePaths.chordDelta },
			{ find: /^@nycode\/chord\/json$/, replacement: workspaceSourcePaths.chordJson },
			{ find: /^@nycode\/chord\/watch$/, replacement: workspaceSourcePaths.chordWatch },
			{ find: /^@nycode\/chord\/output$/, replacement: workspaceSourcePaths.chordOutput },
			{ find: /^@nycode\/chord\/sqlite$/, replacement: workspaceSourcePaths.chordSqlite },
			{ find: /^@nycode\/chord\/sqlite\/node$/, replacement: workspaceSourcePaths.chordSqliteNode },
			{ find: /^@nycode\/chord\/sqlite\/cloudflare$/, replacement: workspaceSourcePaths.chordSqliteCloudflare },
			{ find: /^@nycode\/chord\/telemetry-sqlite$/, replacement: workspaceSourcePaths.chordTelemetrySqlite },
			{ find: /^@nycode\/chord\/http$/, replacement: workspaceSourcePaths.chordHttp },
			{ find: /^@nycode\/chord\/workers$/, replacement: workspaceSourcePaths.chordWorkers },
			{ find: /^@nycode\/chord\/plugins$/, replacement: workspaceSourcePaths.chordPlugins },
			{ find: /^@nycode\/chord\/plugins\/runtime$/, replacement: workspaceSourcePaths.chordPluginsRuntime },
			{ find: /^@nycode\/chord\/app$/, replacement: workspaceSourcePaths.chordApp },
			{ find: /^@nycode\/chord\/web$/, replacement: workspaceSourcePaths.chordWeb },
			{ find: /^@nycode\/chord\/surfaces$/, replacement: workspaceSourcePaths.chordSurfaces },
			{ find: /^@nycode\/chord\/react$/, replacement: workspaceSourcePaths.chordReact },
			{ find: /^@nycode\/chord\/tui$/, replacement: workspaceSourcePaths.chordTui },
			{ find: /^@nycode\/chord\/tui\/launcher$/, replacement: workspaceSourcePaths.chordTuiLauncher },
			{ find: /^@nycode\/telemetry$/, replacement: workspaceSourcePaths.telemetryIndex },
			{ find: /^@nycode\/telemetry\/render$/, replacement: workspaceSourcePaths.telemetryRender },
			{ find: /^@nycode\/telemetry\/testing$/, replacement: workspaceSourcePaths.telemetryTesting },
			{ find: /^@nycode\/schema$/, replacement: workspaceSourcePaths.schemaIndex },
			{ find: /^@nycode\/schema\/formats$/, replacement: workspaceSourcePaths.schemaFormats },
			{ find: /^@nycode\/env$/, replacement: workspaceSourcePaths.envIndex },
			{ find: /^@nycode\/mcp$/, replacement: workspaceSourcePaths.mcpIndex },
			{ find: /^@nycode\/mcp\/config-schema$/, replacement: workspaceSourcePaths.mcpConfigSchema },
			{ find: /^@nycode\/mcp\/oauth$/, replacement: workspaceSourcePaths.mcpOAuth },
			{ find: /^@nycode\/mcp\/testing$/, replacement: workspaceSourcePaths.mcpTesting },
			{ find: /^@nycode\/ai$/, replacement: workspaceSourcePaths.aiIndex },
			{ find: /^@nycode\/ai\/compat$/, replacement: workspaceSourcePaths.aiCompat },
			{ find: /^@nycode\/ai\/models$/, replacement: workspaceSourcePaths.aiModels },
			{ find: /^@nycode\/ai\/oauth$/, replacement: workspaceSourcePaths.aiOAuth },
			...aiGroupedSubpathAliases,
			{
				find: /^@nycode\/ai\/utils\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiUtils}/$1.ts`,
			},
			{
				find: /^@nycode\/ai\/api\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiApi}/$1.ts`,
			},
			{
				find: /^@nycode\/ai\/providers\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiProviders}/$1.ts`,
			},
			{ find: /^@nycode\/agent-core$/, replacement: workspaceSourcePaths.agentIndex },
			{ find: /^@nycode\/codemode$/, replacement: workspaceSourcePaths.codemodeIndex },
			{ find: /^@nycode\/codemode\/declarations$/, replacement: workspaceSourcePaths.codemodeDeclarations },
			{ find: /^@nycode\/codemode\/source$/, replacement: workspaceSourcePaths.codemodeSource },
			{ find: /^@nycode\/tui$/, replacement: workspaceSourcePaths.tuiIndex },
		],
	},
});
