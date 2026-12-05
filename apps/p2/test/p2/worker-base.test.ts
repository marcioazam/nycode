// The session worker's base (Chord's worker base of src/hosts/worker.ts): a fork loads no provider SDK and no esbuild
// (nycode-ai's provider APIs stay lazy chunks), and the OAuth flows and Bedrock, which nycode-ai imports through variable
// specifiers by default, are lazy chunks of the snapshot (worker-oauth.test.ts runs them).

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { buildWorkerBase, type WorkerBase } from "../../../../packages/chord/src/node/workers/base.ts";

const WORKER = fileURLToPath(new URL("../../src/hosts/worker.ts", import.meta.url));
const AI_SOURCE = fileURLToPath(new URL("../../../../packages/ai/src/", import.meta.url));
// As the server forks session workers (src/hosts/server.ts).
const EXEC_ARGV = ["--max-semi-space-size=2", "--import", new URL("../../src/source.ts", import.meta.url).href];

/** Installed packages a fork must not load before a request needs them. */
const LAZY_PACKAGES = ["@anthropic-ai/sdk", "openai", "@google/genai", "@mistralai/", "@aws-sdk/", "esbuild"];

let base: WorkerBase;

before(async () => {
	base = await buildWorkerBase(WORKER, EXEC_ARGV);
});

after(() => base.remove());

test("a fork's static graph has no provider SDK and no esbuild", () => {
	const { externals } = staticGraph(base.file());
	// Non-vacuous check: real minified imports beyond the banner's `node:module` must be discovered.
	assert.ok(externals.some((specifier) => specifier !== "node:module"));
	const loaded = externals.filter((specifier) =>
		LAZY_PACKAGES.some((name) => specifier.includes(`/node_modules/${name}`)),
	);
	assert.deepEqual(loaded, []);
});

test("the OAuth flows and Bedrock are lazy chunks of the snapshot", () => {
	const { chunks } = staticGraph(base.file());
	for (const source of [
		"auth/oauth/radius.ts",
		"auth/oauth/authorization-code/anthropic.ts",
		"api/bedrock/bedrock-converse-stream.ts",
	]) {
		const holders = chunksWith(join(AI_SOURCE, source));
		assert.equal(holders.length, 1, source);
		assert.ok(!chunks.includes(holders[0]!), `${source} is imported statically`);
	}
});

test("staticGraph discovers minified named, namespace, side-effect, and re-export imports while ignoring dynamic import()", async () => {
	const dir = mkdtempSync(join(tmpdir(), "p2-static-graph-"));
	try {
		const entry = join(dir, "worker.mjs");
		writeFileSync(
			entry,
			[
				'import { createRequire as __chordCreateRequire } from "node:module"; const require = __chordCreateRequire(import.meta.url);',
				'import{readFileSync}from"node:fs";import*as path from"node:path";import"./chunk-side.mjs";export{v}from"./chunk-reexport.mjs";',
				'export const lazy=()=>import("file:///app/node_modules/@anthropic-ai/sdk/index.js");',
				"console.log(readFileSync,path);",
			].join("\n"),
		);
		writeFileSync(
			join(dir, "chunk-side.mjs"),
			'import{build}from"file:///app/node_modules/esbuild/lib/main.js";export default build;',
		);
		writeFileSync(
			join(dir, "chunk-reexport.mjs"),
			'import d,{x}from"file:///app/node_modules/@google/genai/dist/index.mjs";export const v=[d,x];',
		);

		const graph = staticGraph(entry);
		assert.deepEqual(graph.chunks.sort(), ["chunk-reexport.mjs", "chunk-side.mjs", "worker.mjs"]);
		assert.ok(graph.externals.includes("node:fs"));
		assert.ok(graph.externals.includes("node:path"));
		assert.ok(graph.externals.includes("file:///app/node_modules/esbuild/lib/main.js"));
		assert.ok(graph.externals.includes("file:///app/node_modules/@google/genai/dist/index.mjs"));
		assert.ok(!graph.externals.includes("file:///app/node_modules/@anthropic-ai/sdk/index.js"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("staticGraph discovers minified named imports emitted by buildWorkerBase", async () => {
	const dir = mkdtempSync(join(tmpdir(), "p2-worker-base-fixture-"));
	let fixtureBase: WorkerBase | undefined;
	try {
		const entry = join(dir, "entry.ts");
		writeFileSync(entry, 'import { readFileSync } from "node:fs";\nexport const fn = () => readFileSync;\n');
		fixtureBase = await buildWorkerBase(entry, EXEC_ARGV);
		const { externals } = staticGraph(fixtureBase.file());
		assert.ok(externals.includes("node:fs"), `expected node:fs in ${JSON.stringify(externals)}`);
	} finally {
		fixtureBase?.remove();
		rmSync(dir, { recursive: true, force: true });
	}
});

/** The chunks (file names) the entry imports statically, transitively, and the external modules they import. */
function staticGraph(entry: string): { chunks: string[]; externals: string[] } {
	const dir = dirname(entry);
	const chunks: string[] = [];
	const externals = new Set<string>();
	const visit = (name: string): void => {
		if (chunks.includes(name)) return;
		chunks.push(name);
		const code = readFileSync(join(dir, name), "utf8");
		const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
		for (const statement of source.statements) {
			const specifier =
				ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
					? statement.moduleSpecifier
					: undefined;
			if (!specifier || !ts.isStringLiteral(specifier)) continue;
			if (specifier.text.startsWith("./")) visit(specifier.text.slice(2));
			else externals.add(specifier.text);
		}
	};
	visit(parse(entry).base);
	return { chunks, externals: [...externals] };
}

/** The bundle's modules that hold the module `source`: their source maps (`<name>.map` beside them) name it. */
function chunksWith(source: string): string[] {
	const dir = dirname(base.file());
	return readdirSync(dir)
		.filter((name) => name.endsWith(".mjs"))
		.filter((name) => {
			const { sources, sourceRoot } = JSON.parse(readFileSync(join(dir, `${name}.map`), "utf8")) as SourceMap;
			return sources.some((path) => fileURLToPath(new URL(path, sourceRoot)) === source);
		});
}

type SourceMap = { readonly sources: readonly string[]; readonly sourceRoot: string };
