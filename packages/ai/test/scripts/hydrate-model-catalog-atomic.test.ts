import type * as Fs from "node:fs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateModelCatalog } from "../../scripts/hydrate-model-catalog.ts";
import { createFixture, removeFixtures } from "./model-data-fixture.ts";

const failures = vi.hoisted(() => ({ stagedSwap: false }));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		renameSync: (from: Fs.PathLike, to: Fs.PathLike) => {
			// The move of the staged data into place, the last step of a hydration.
			if (failures.stagedSwap && String(from).includes(".model-hydration-") && String(from).endsWith(`${sep}data`)) {
				throw new Error("rename failed");
			}
			actual.renameSync(from, to);
		},
	};
});

afterEach(() => {
	failures.stagedSwap = false;
	removeFixtures();
});

describe("model catalog hydration when the data cannot be put in place", () => {
	// Before the fix the current data was deleted before the new data was moved in, so a failed move left none.
	it("keeps the current data", () => {
		const { dataDir, packageRoot, values } = createFixture();
		const catalogPath = join(packageRoot, "catalog.json");
		writeFileSync(catalogPath, JSON.stringify({ "test-provider": [values["chat:model-a"]] }));
		const before = readFileSync(join(dataDir, "test-provider.json"), "utf8");
		failures.stagedSwap = true;

		expect(() => hydrateModelCatalog(packageRoot, catalogPath)).toThrow("rename failed");

		expect(readFileSync(join(dataDir, "test-provider.json"), "utf8")).toBe(before);
		expect(existsSync(join(dataDir, ".manifest.json"))).toBe(true);
	});
});
