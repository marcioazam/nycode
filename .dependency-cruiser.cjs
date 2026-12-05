/**
 * dependency-cruiser config (codebase-review epic 2026-12-01). Report and baseline:
 * docs/audits/epic-revisao-codebase-2026-12-01/00-ferramentas.md
 *
 * Run from the repository root (the TypeScript package is required, see the guard below):
 *   npx --yes -p dependency-cruiser@18.9.0 -p typescript@6.0.3 depcruise --config .dependency-cruiser.cjs \
 *     --output-type err packages apps scripts
 *
 * The boundary rules mirror scripts/ci/lint/boundaries/layer_boundaries.py, which stays their owner:
 * change both together. Type-only imports are ignored there and absent here (`tsPreCompilationDeps: false`):
 * the graph holds exactly the imports Node executes after erasing types.
 */
const { realpathSync } = require("node:fs");
const { createRequire } = require("node:module");

// dependency-cruiser 18.9.0 imports "typescript" from its own install directory and supports <7.0.0 || >=7.1.0.
// A plain `npx dependency-cruiser` has none there, and the root's 7.0.x is rejected. Without a compiler it
// silently cruises only .js/.mjs/.cjs and misreads the .ts files those import (659 modules, bogus cycles), so
// fail instead. Plain `-p typescript` or `@5.9.3` do not help: npx finds those in this repository and installs
// nothing next to dependency-cruiser.
function cruiserTypeScriptVersion() {
	try {
		return createRequire(realpathSync(process.argv[1]))("typescript/package.json").version;
	} catch {
		return "none"; // not installed next to dependency-cruiser
	}
}
const tsVersion = cruiserTypeScriptVersion();
if (/^(none|7\.0\.)/.test(tsVersion)) {
	throw new Error(
		`dependency-cruiser cannot parse TypeScript here (typescript next to it: ${tsVersion}). Run: ` +
			"npx --yes -p dependency-cruiser@18.9.0 -p typescript@6.0.3 depcruise --config .dependency-cruiser.cjs " +
			"--output-type err packages apps scripts",
	);
}

// layer_boundaries.py checks TypeScript sources only, outside test/ and examples/.
const SOURCE = "\\.[cm]?tsx?$";
const NOT_SOURCE = ["(^|/)(test|examples)/", "\\.d\\.ts$"];
const TEST_FILE = ["(^|/)(test|tests|__tests__|test-workers)/", "\\.(test|spec)\\.[cm]?[jt]sx?$"];
const CODING_AGENT = "^packages/coding-agent/src";
const EXTENSIONS = `${CODING_AGENT}/extensions`;
const exact = (path) => `^${path.replaceAll(".", "\\.")}$`;

// PACKAGE_REQUIRES of layer_boundaries.py: the packages each package may import at runtime.
const PACKAGE_REQUIRES = {
	schema: [],
	telemetry: [],
	ai: ["schema", "telemetry"],
	tui: ["schema", "telemetry"],
	mcp: ["schema", "telemetry"],
	codemode: ["schema", "telemetry"],
	chord: ["schema", "telemetry"],
	agent: ["ai", "schema", "telemetry"],
	durable: ["ai", "chord", "codemode", "schema", "telemetry"],
	env: ["durable", "chord", "ai", "schema", "telemetry"],
	"coding-agent": ["agent", "ai", "codemode", "mcp", "tui", "schema", "telemetry"],
	evals: ["coding-agent", "ai", "agent", "schema", "telemetry"],
};

// CORE_ALLOWED_EXTENSION_SEAMS of layer_boundaries.py: core file -> the private extension files it may import.
const CORE_ALLOWED_EXTENSION_SEAMS = {
	"packages/coding-agent/src/core/permissions/bypass-command.ts": [
		"packages/coding-agent/src/extensions/transcript-rendering/icons.ts",
	],
	"packages/coding-agent/src/core/permissions/gate.ts": [
		"packages/coding-agent/src/extensions/claude-hooks/claude-tools.ts",
	],
	"packages/coding-agent/src/core/providers/radius/radius-mcp.ts": ["packages/coding-agent/src/extensions/mcp/config.ts"],
};

// EXTENSION_REQUIRES of layer_boundaries.py: the sibling extensions each extension may import at runtime.
const EXTENSION_REQUIRES = {
	"auto-resume": ["transcript-rendering"],
	"claude-compat": ["subagent", "transcript-rendering"],
	"claude-hooks": ["claude-compat", "env-settings"],
	"claude-rules": ["context-file-imports"],
	"claude-skills": ["claude-commands"],
	"code-blocks": ["ui"],
	codemode: ["tool-search"],
	"command-palette": ["claude-compat", "dev-commands", "sheet-dialogs", "transcript-rendering"],
	diagnostics: ["sheet-dialogs", "transcript-rendering"],
	"effort-sandwich": ["headless-lean"],
	footer: ["transcript-rendering", "ui"],
	goal: ["claude-hooks", "plan-mode"],
	"hook-message-view": ["transcript-rendering", "ui"],
	"image-open": ["transcript-rendering"],
	mcp: ["codemode", "run", "tool-search"],
	"model-lock": ["subagent"],
	monitor: ["run"],
	notify: ["sheet-dialogs", "todo", "ui"],
	"plan-gate": ["completion-gate", "plan-mode", "transcript-rendering"],
	"plan-mode": ["goal", "subagent"],
	"queued-messages": ["transcript-rendering"],
	run: ["subagent", "todo"],
	"sheet-dialogs": ["ui"],
	"status-line": ["claude-compat", "claude-hooks", "output-styles", "subagent"],
	subagent: ["claude-skills", "memory", "prefix-cache-1h", "todo", "transcript-rendering"],
	"transcript-rendering": ["status-line", "todo", "ui"],
	ui: ["claude-compat", "sheet-dialogs", "transcript-rendering"],
};

// LOW_LEVEL_AREAS of layer_boundaries.py: the areas of src below core, extensions and modes (the former src/utils).
const LOW_LEVEL_AREAS = [
	"async",
	"browser",
	"clipboard",
	"fs",
	"git",
	"image",
	"management-http",
	"process",
	"self-update",
	"syntax-highlight",
	"terminal",
	"text",
];

module.exports = {
	forbidden: [
		{
			name: "no-runtime-circular",
			severity: "error",
			// Type-only edges are excluded along the whole cycle by leaving them out of the graph
			// (`tsPreCompilationDeps: false`), not by `viaOnly: { dependencyTypesNot: ["type-only"] }`:
			// dependency-cruiser keeps one cycle per edge, found on the full graph, and `viaOnly` drops it when it
			// has a type-only edge even if another cycle through that edge is all runtime. Measured here on
			// 2026-12-01: that hid a 6-module runtime cycle in packages/chord/src/{host,jobs}. A top-level
			// `to.dependencyTypesNot` is weaker still: it tests only the first edge.
			comment: "Runtime import cycle (dynamic import() edges count).",
			from: {},
			to: { circular: true },
		},
		{
			name: "src-not-to-test",
			severity: "error",
			comment: "Source code must not import test files at runtime.",
			from: { path: "(^|/)src/", pathNot: TEST_FILE },
			to: { path: TEST_FILE },
		},
		...Object.entries(PACKAGE_REQUIRES).map(([pkg, allowed]) => ({
			name: `package-requires/${pkg}`,
			severity: "error",
			comment: `packages/${pkg} may import at runtime only: ${allowed.join(", ") || "no other package"}.`,
			from: { path: `^packages/${pkg}/.+${SOURCE}`, pathNot: NOT_SOURCE },
			to: { path: "^packages/[^/]+/", pathNot: `^packages/(${[pkg, ...allowed].join("|")})/` },
		})),
		{
			name: "coding-agent-low-level-not-to-extensions-or-modes",
			severity: "error",
			comment: `src/{${LOW_LEVEL_AREAS.join(",")}} cannot import upward from src/extensions or src/modes.`,
			from: { path: `${CODING_AGENT}/(${LOW_LEVEL_AREAS.join("|")})/` },
			to: { path: `${CODING_AGENT}/(extensions|modes)/` },
		},
		{
			name: "coding-agent-core-not-to-private-extension",
			severity: "error",
			comment: "src/core may import only extensions/_shared (extract the shared contract there).",
			from: { path: `${CODING_AGENT}/core/`, pathNot: Object.keys(CORE_ALLOWED_EXTENSION_SEAMS).map(exact) },
			to: { path: `${EXTENSIONS}/`, pathNot: `${EXTENSIONS}/_shared/` },
		},
		...Object.entries(CORE_ALLOWED_EXTENSION_SEAMS).map(([core, seams]) => ({
			name: `coding-agent-core-seam/${core.slice("packages/coding-agent/src/core/".length)}`,
			severity: "error",
			comment: `Declared seam: besides extensions/_shared this file may import only ${seams.join(", ")}.`,
			from: { path: exact(core) },
			to: { path: `${EXTENSIONS}/`, pathNot: [`${EXTENSIONS}/_shared/`, ...seams.map(exact)] },
		})),
		...Object.entries(EXTENSION_REQUIRES).map(([extension, allowed]) => ({
			name: `extension-requires/${extension}`,
			severity: "error",
			comment: `extensions/${extension} may import at runtime only _shared and: ${allowed.join(", ")}.`,
			from: { path: `${EXTENSIONS}/${extension}/` },
			to: {
				path: `${EXTENSIONS}/`,
				pathNot: `${EXTENSIONS}/(${["_shared", extension, ...allowed].join("|")})/`,
			},
		})),
		{
			name: "extension-isolation",
			severity: "error",
			comment: "An extension without an EXTENSION_REQUIRES entry may import only extensions/_shared and itself.",
			from: {
				path: `${EXTENSIONS}/([^/]+)/`,
				pathNot: `${EXTENSIONS}/(${["_shared", ...Object.keys(EXTENSION_REQUIRES)].join("|")})/`,
			},
			to: { path: `${EXTENSIONS}/`, pathNot: `${EXTENSIONS}/(_shared|$1)/` },
		},
	],
	options: {
		// Dependencies, build output, coverage reports and gitignored generated data are not first-party source.
		exclude: {
			path: ["(^|/)(node_modules|dist)/", "^(packages|apps)/[^/]+/coverage/", "^packages/ai/src/providers/data/"],
		},
		// Extract imports from the transpiled output: with the tsconfig's `verbatimModuleSyntax` that is every
		// import except the type-only ones, the same set Node executes.
		tsPreCompilationDeps: false,
		// `paths` maps the workspace packages (`@nycode/*`) to their sources. dependency-cruiser takes one tsconfig:
		// apps/p2's repeats the root mappings and adds `@p2/app/v1`; it lacks only the root's five chord test
		// example aliases (`@acme/app/*`, `@notes/app/*`, `@board/app/*`, `@chat/app/*`, `@tally/app/*`).
		tsConfig: { fileName: "apps/p2/tsconfig.json" },
		enhancedResolveOptions: {
			exportsFields: ["exports"],
			// "source": workspace packages (and apps/p3's self-imports) resolve to src/, not to an absent dist/.
			conditionNames: ["source", "import", "require", "node", "default", "types"],
			extensions: [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
		},
	},
};
