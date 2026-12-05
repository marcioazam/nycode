import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
	compareModelCatalogNycodeVersions,
	getModelCatalogArtifactKey,
	getModelCatalogProviderKey,
	type ModelCatalogIndex,
	parseModelCatalogIndex,
	parseModelCatalogRepresentation,
	parseModelCatalogRequest,
	selectModelCatalog,
} from "./model-catalog-protocol.ts";

const legacyRevision = `sha256-${"a".repeat(64)}`;
const mixedApiRevision = `sha256-${"b".repeat(64)}`;
const index: ModelCatalogIndex = {
	schemaVersion: 1,
	defaultRevision: mixedApiRevision,
	catalogs: [
		{ minimumNycodeVersion: "0.80.7", revision: legacyRevision },
		{ minimumNycodeVersion: "0.85.0", revision: mixedApiRevision },
	],
};

test("builds revision scoped storage keys", () => {
	assert.equal(
		getModelCatalogArtifactKey(legacyRevision, "models.json"),
		`models/v1/revisions/${legacyRevision}/models.json`,
	);
	assert.equal(
		getModelCatalogProviderKey(legacyRevision, "openrouter", "legacy"),
		`models/v1/revisions/${legacyRevision}/providers/openrouter.json`,
	);
	assert.equal(
		getModelCatalogProviderKey(legacyRevision, "openrouter", "typed"),
		`models/v1/revisions/${legacyRevision}/providers/openrouter.all.json`,
	);
});

test("orders Nycode versions with semver precedence", () => {
	assert.ok(compareModelCatalogNycodeVersions("0.85.0", "0.84.4") > 0);
	assert.ok(compareModelCatalogNycodeVersions("0.85.0-rc.1", "0.85.0") < 0);
	assert.ok(compareModelCatalogNycodeVersions("0.85.0-rc.2", "0.85.0-rc.10") < 0);
	assert.equal(compareModelCatalogNycodeVersions("v1.0.0", "1.0.0+build"), 0);
	assert.throws(() => compareModelCatalogNycodeVersions("0.85", "0.85.0"), /Invalid Nycode version/);
});

test("selects the newest catalog a Nycode version supports", () => {
	// Regression test for #9099: released clients before 0.85.0 cannot use the mixed-API catalog.
	assert.equal(selectModelCatalog(index, "0.84.4")?.revision, legacyRevision);
	assert.equal(selectModelCatalog(index, "0.85.0-rc.1")?.revision, legacyRevision);
	assert.equal(selectModelCatalog(index, "0.85.0")?.revision, mixedApiRevision);
	assert.equal(selectModelCatalog(index, "1.0.0")?.revision, mixedApiRevision);
	assert.equal(selectModelCatalog(index, "0.80.6"), undefined);
	assert.equal(selectModelCatalog(index, undefined)?.revision, mixedApiRevision);
});

test("serves Nycode user agents the catalog for their version", () => {
	// Regression test for #9099: released clients identify themselves only by User-Agent.
	assert.deepEqual(
		parseModelCatalogRequest(
			"https://catalog.example.test/api/models/providers/openrouter?types=chat%2Cimage",
			"nycode/0.84.4 (linux; node/v22.0.0; x64)",
		),
		{ kind: "catalog", nycodeVersion: "0.84.4", representation: "typed" },
	);
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models", "nycode/0.84.4"), {
		kind: "catalog",
		nycodeVersion: "0.84.4",
		representation: "legacy",
	});
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models", "Nycode/1.0.0 (a; b; c; d)"), {
		kind: "catalog",
		nycodeVersion: "1.0.0",
		representation: "legacy",
	});
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models", "nycode/1.0.0 (a;b)"), {
		kind: "catalog",
		nycodeVersion: "1.0.0",
		representation: "legacy",
	});
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models", "nycode/1.0.0 (a;)"), {
		kind: "catalog",
		nycodeVersion: undefined,
		representation: "legacy",
	});
	const attack = `nycode/! (';${" ".repeat(20_000)}`;
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models", attack), {
		kind: "catalog",
		nycodeVersion: undefined,
		representation: "legacy",
	});
	assert.deepEqual(
		parseModelCatalogRequest(
			"https://catalog.example.test/api/models",
			`nycode/1.0.0 (a;${" ".repeat(20_000)}b;${" ".repeat(20_000)}c)`,
		),
		{
			kind: "catalog",
			nycodeVersion: "1.0.0",
			representation: "legacy",
		},
	);
	assert.deepEqual(
		parseModelCatalogRequest("https://catalog.example.test/api/models", `nycode/1.0.0 (a;${" ".repeat(20_000)}`),
		{
			kind: "catalog",
			nycodeVersion: undefined,
			representation: "legacy",
		},
	);
});

test("parses Nycode user agents with a linear scanner rather than regex", () => {
	const source = readFileSync(new URL("./model-catalog-protocol.ts", import.meta.url), "utf8");
	const match = /function nycodeUserAgentVersion\b[\s\S]*?\n\}/.exec(source);
	assert.ok(match, "expected nycodeUserAgentVersion definition in model-catalog-protocol.ts");
	const codeWithoutStringsOrComments = match[0]
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\/\/[^\n]*/g, "")
		.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');
	assert.doesNotMatch(codeWithoutStringsOrComments, /\bRegExp\b/);
	assert.doesNotMatch(codeWithoutStringsOrComments, /\.(?:exec|test|match|matchAll|search)\s*\(/);
	assert.doesNotMatch(codeWithoutStringsOrComments, /\/[^\n/]+\/[dgimsuvy]*/);
});

test("serves explicit and unversioned catalog requests", () => {
	assert.deepEqual(
		parseModelCatalogRequest(
			"https://catalog.example.test/api/models?nycode-version=0.83.0",
			"nycode/0.85.1 (linux; node/v22.0.0; x64)",
		),
		{ kind: "catalog", nycodeVersion: "0.83.0", representation: "legacy" },
	);
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models?types=chat", "curl/8.0.0"), {
		kind: "catalog",
		nycodeVersion: undefined,
		representation: "typed",
	});
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models", "nycode/latest"), {
		kind: "catalog",
		nycodeVersion: undefined,
		representation: "legacy",
	});
});

test("rejects invalid catalog request parameters", () => {
	assert.deepEqual(
		parseModelCatalogRequest("https://catalog.example.test/api/models?nycode-version=latest", undefined),
		{
			kind: "invalid",
			error: "Invalid Nycode version.",
		},
	);
	assert.deepEqual(parseModelCatalogRequest("https://catalog.example.test/api/models?types=", "nycode/0.84.4"), {
		kind: "invalid",
		error: "Invalid model types.",
	});
	assert.equal(parseModelCatalogRepresentation("chat,-image"), undefined);
	assert.equal(parseModelCatalogRepresentation(null), "legacy");
});

test("validates stored indexes and drops publication metadata", () => {
	assert.deepEqual(
		parseModelCatalogIndex({
			...index,
			catalogs: index.catalogs.map((catalog) => ({ ...catalog, sourceCommit: "abc", modelCount: 1 })),
		}),
		index,
	);
	assert.throws(() => parseModelCatalogIndex({ ...index, schemaVersion: 2 }), /index is invalid/);
	assert.throws(() => parseModelCatalogIndex({ ...index, defaultRevision: `sha256-${"c".repeat(64)}` }), /invalid/);
	assert.throws(
		() =>
			parseModelCatalogIndex({ ...index, catalogs: [{ minimumNycodeVersion: "latest", revision: legacyRevision }] }),
		/invalid/,
	);
});
