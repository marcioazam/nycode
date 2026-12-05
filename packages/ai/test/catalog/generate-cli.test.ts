import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeGeneratorRoots, runGenerator } from "./sources/upstream-catalog-mock.ts";

afterEach(removeGeneratorRoots);

describe("catalog generator command line", () => {
	// Before the fix `--json-output <dir>` deleted the whole directory, so pointing it at a directory that
	// held anything else (a checkout, a home directory) destroyed that content.
	it("replaces only the files of the JSON catalog in the output directory", () => {
		const run = runGenerator({}, undefined, (outputPath) => {
			writeFileSync(join(outputPath, "keep.txt"), "unrelated");
			writeFileSync(join(outputPath, "models.json"), "stale");
			mkdirSync(join(outputPath, "providers"));
			writeFileSync(join(outputPath, "providers", "removed-provider.json"), "stale");
		});
		expect(run.result.status, `${run.result.stdout}\n${run.result.stderr}`).toBe(0);
		expect(readFileSync(join(run.outputPath, "keep.txt"), "utf8")).toBe("unrelated");
		expect(existsSync(join(run.outputPath, "providers", "removed-provider.json"))).toBe(false);
		const providerIds: string[] = JSON.parse(readFileSync(join(run.outputPath, "providers.json"), "utf8"));
		expect(providerIds).toEqual([...providerIds].sort());
		expect(providerIds).toEqual(expect.arrayContaining(["openrouter", "typesafe"]));
		expect(Object.keys(JSON.parse(readFileSync(join(run.outputPath, "models.json"), "utf8")))).toEqual(providerIds);
		expect(existsSync(join(run.outputPath, "providers", "openrouter.all.json"))).toBe(true);
	});

	it("indents the JSON catalog only with --pretty", () => {
		const compact = readFileSync(join(runGenerator({}).outputPath, "providers.json"), "utf8");
		const pretty = readFileSync(
			join(
				runGenerator({}, (outputPath) => ["--json-only", "--pretty", "--json-output", outputPath]).outputPath,
				"providers.json",
			),
			"utf8",
		);
		const providerIds: unknown = JSON.parse(compact);
		expect(compact).toBe(`${JSON.stringify(providerIds)}\n`);
		expect(pretty).toBe(`${JSON.stringify(providerIds, null, 2)}\n`);
	});

	const rejected: [name: string, args: string[], message: string][] = [
		[
			"a flag where the output directory belongs",
			["--json-only", "--json-output", "--pretty"],
			"requires a directory",
		],
		["a missing output directory", ["--json-only", "--json-output"], "requires a directory"],
		["--json-only without an output directory", ["--json-only"], "--json-only requires --json-output"],
		["an unknown argument", ["--json-only", "--frobnicate"], "Unknown argument: --frobnicate"],
	];
	it.each(rejected)("rejects %s", (_name, args, message) => {
		const run = runGenerator({}, () => args);
		expect(run.result.status).toBe(1);
		expect(run.result.stderr).toContain(message);
		// Nothing was fetched or written for a rejected command line.
		expect(run.result.stdout).not.toContain("Fetching");
		expect(existsSync(join(run.outputPath, "models.json"))).toBe(false);
	});

	it("rejects --data-only combined with JSON output", () => {
		const run = runGenerator({}, (outputPath) => ["--data-only", "--json-output", outputPath]);
		expect(run.result.status).toBe(1);
		expect(run.result.stderr).toContain("--data-only cannot be combined with JSON catalog output");
	});
});
