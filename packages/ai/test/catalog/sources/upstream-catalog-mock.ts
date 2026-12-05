import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ModelsDevV2Catalog } from "../../../catalog/sources/models-dev.ts";
import type { Api, Model } from "../../../src/types/model-types.ts";

const packageRoot = fileURLToPath(new URL("../../..", import.meta.url));
const generatorRoots: string[] = [];

/** Remove the temporary directories of every `runGenerator` call; call it from `afterEach`. */
export function removeGeneratorRoots(): void {
	for (const root of generatorRoots.splice(0)) rmSync(root, { force: true, recursive: true });
}

/**
 * Write a `node --import` preload that serves every upstream catalog the
 * generator fetches: the given models.dev v2 catalog, and minimal responses for
 * the other sources. Any other request fails.
 */
export function writeUpstreamMock(preloadPath: string, modelsDev: ModelsDevV2Catalog): void {
	const responses = {
		"https://models.dev/experimental/v2.0/api.json": modelsDev,
		"https://models.dev/models.json?type=decision": {
			"typesafe/jev-latest": { id: "typesafe/jev-latest", name: "Jev", type: "decision", limit: { context: 64000 } },
		},
		"https://openrouter.ai/api/v1/models": { data: [] },
		"https://openrouter.ai/api/v1/models?output_modalities=image": {
			data: [
				{
					id: "test/image",
					name: "Test Image",
					architecture: { input_modalities: ["text"], output_modalities: ["image"] },
					pricing: {},
				},
			],
		},
		"https://openrouter.ai/api/v1/models?output_modalities=decisions": { data: [] },
		"https://ai-gateway.vercel.sh/v1/models": { data: [] },
	};
	writeFileSync(
		preloadPath,
		`const responses = ${JSON.stringify(responses)};\n` +
			`globalThis.fetch = async (input) => {\n` +
			`  const url = String(input);\n` +
			`  if (url in responses) return Response.json(responses[url]);\n` +
			`  throw new Error(\`Unexpected fetch: \${url}\`);\n` +
			`};\n`,
	);
}

export interface GeneratorRun {
	result: SpawnSyncReturns<string>;
	/** The directory the run was told to write the JSON catalog to. */
	outputPath: string;
	/** Parse `providers/<id>.json` of the generated catalog, keyed by model id. */
	provider(providerId: string): Record<string, Model<Api>>;
}

/**
 * Run `catalog/generate.ts` in a child process against the mocked upstream catalogs.
 * `args` receives the output directory and returns the command-line flags; `prepare`
 * may create files in that directory before the run.
 */
export function runGenerator(
	modelsDev: ModelsDevV2Catalog,
	args: (outputPath: string) => string[] = (outputPath) => ["--json-only", "--json-output", outputPath],
	prepare?: (outputPath: string) => void,
): GeneratorRun {
	const root = mkdtempSync(join(tmpdir(), "nycode-catalog-generation-"));
	generatorRoots.push(root);
	const preloadPath = join(root, "mock-catalog.mjs");
	const outputPath = join(root, "catalog");
	writeUpstreamMock(preloadPath, modelsDev);
	if (prepare) {
		mkdirSync(outputPath);
		prepare(outputPath);
	}
	const result = spawnSync(
		process.execPath,
		["--import", pathToFileURL(preloadPath).href, join(packageRoot, "catalog/generate.ts"), ...args(outputPath)],
		// The temporary root is the working directory, so a relative `--json-output` never lands in the package.
		{ cwd: root, encoding: "utf8", timeout: 10_000 },
	);
	return {
		result,
		outputPath,
		provider: (providerId) =>
			JSON.parse(readFileSync(join(outputPath, "providers", `${providerId}.json`), "utf8")) as Record<
				string,
				Model<Api>
			>,
	};
}

/** A generated model by id; fails the test with the known ids when it is missing. */
export function requireModel(models: Record<string, Model<Api>>, id: string): Model<Api> {
	const model = models[id];
	if (!model) throw new Error(`Generated catalog has no model ${id} (has: ${Object.keys(models).join(", ")})`);
	return model;
}
