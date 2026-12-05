// What a build used and what a discovery makes stale: readers of directories no longer discovered, facets
// forgotten, retry marks, builds compared with the changes before and during them (ERNDL-1292, ERNDL-1305).

import type * as Fs from "node:fs";
import type * as FsPromises from "node:fs/promises";
import type * as Path from "node:path";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import { type BuiltFacet, discoverPlugins } from "../../../../../src/node/plugins/index.ts";
import { KINDS, writeFiles } from "../../support.ts";
import { watched } from "./helpers.ts";
import type * as MockFs from "./mock-fs.ts";
import { comparisons } from "./mock-fs.ts";

vi.mock("node:path", async (importOriginal) => {
	const { pathMock } = await vi.importActual<typeof MockFs>("./mock-fs.ts");
	return pathMock(await importOriginal<typeof Path>());
});

vi.mock("node:fs", async (importOriginal) => {
	const { fsMock } = await vi.importActual<typeof MockFs>("./mock-fs.ts");
	return fsMock(await importOriginal<typeof Fs>());
});

vi.mock("node:fs/promises", async (importOriginal) => {
	const { fsPromisesMock } = await vi.importActual<typeof MockFs>("./mock-fs.ts");
	return fsPromisesMock(await importOriginal<typeof FsPromises>());
});

describe("what a build used, and what a discovery makes stale (ERNDL-1292, ERNDL-1305)", () => {
	/** A built script of `plugin`'s worker facet that read `inputs`. */
	const script = (plugin: string, inputs: readonly string[]): BuiltFacet => ({
		kind: "script",
		plugin,
		facet: "worker",
		source: "",
		digest: "",
		inputs: inputs.map((file) => ({ file, hash: "" })),
		copied: [],
		assets: [],
	});

	it("marks the readers of a plugin directory no longer discovered; never for a single-file plugin's", async () => {
		const { root, watcher } = await watched();
		await writeFiles(root, { "hello.worker.ts": "" });
		const discovery = await discoverPlugins([root], { kinds: KINDS }, context);
		// A single-file plugin's directory is its root: the files of every plugin there lie in it.
		const withoutHello = discovery.plugins.filter(({ name }) => name !== "hello");
		expect(watcher.markReaders(discovery.plugins, withoutHello)).toEqual([]);
		expect(watcher.value).toMatchObject({ dirty: [] });
		const withoutContracts = discovery.plugins.filter(({ name }) => name !== "@test/contracts");
		expect(watcher.markReaders(discovery.plugins, withoutContracts)).toEqual(["@test/a", "@test/b"]);
		expect(watcher.value).toMatchObject({ dirty: ["@test/a", "@test/b"] });
		watcher.close();
	});

	it("walks no other facet of a plugin one of its facets already marked (Astra, ERNDL-1305 round 1)", async () => {
		const { root, watcher } = await watched();
		const discovery = await discoverPlugins([root], { kinds: KINDS }, context);
		const contracts = join(root, "contracts");
		// a's worker facet copied the contract; its server facet read 1,000 files of its own.
		const own = Array.from({ length: 1_000 }, (_, i) => join(root, "a", `own-${i}.ts`));
		watcher.built({ ...script("@test/a", own), facet: "server" } as BuiltFacet, watcher.building());
		const withoutContracts = discovery.plugins.filter(({ name }) => name !== "@test/contracts");
		comparisons.from = contracts;
		comparisons.count = 0;
		try {
			expect(watcher.markReaders(discovery.plugins, withoutContracts)).toEqual(["@test/a", "@test/b"]);
			// The facets that mark their plugins (a's worker, b's server) compare their two files each; a's server facet,
			// registered after a was marked, is not walked (1,000 comparisons without the skip).
			expect(comparisons.count).toBe(4);
		} finally {
			comparisons.from = "";
		}
		watcher.close();
	});

	it("forgets what a facet used once discovery no longer has it, its plugin's other facets kept", async () => {
		const { root, watcher } = await watched();
		const contract = join(root, "contracts", "contract.ts");
		watcher.built({ ...script("@test/b", [contract]), facet: "server" } as BuiltFacet, watcher.building());
		const found = await discoverPlugins([root], { kinds: KINDS }, context);
		// a's worker facet went (a stays, with no facet), b's server facet stays.
		const discovery = {
			plugins: found.plugins.map((plugin) => (plugin.name === "@test/a" ? { ...plugin, facets: {} } : plugin)),
			problems: [],
		};
		watcher.know(discovery, watcher.discoverySnapshot());
		watcher.applied(["@test/a", "@test/b"], watcher.snapshot(["@test/a", "@test/b"]));
		watcher.mark(contract);
		expect(watcher.value).toMatchObject({ dirty: ["@test/b", "@test/contracts"] });
		watcher.close();
	});

	it("gives a retry mark to a plugin without one, keeping a newer mark it has", async () => {
		const { root, watcher } = await watched();
		watcher.mark(join(root, "b", "server.ts"));
		const snapshot = watcher.snapshot(["@test/a", "@test/b"]);
		watcher.retry(["@test/a", "@test/b"]);
		watcher.applied(["@test/a", "@test/b"], snapshot);
		// a's new mark outlives the snapshot; b's mark is its own change's, which the snapshot covers.
		expect(watcher.value).toMatchObject({ dirty: ["@test/a"] });
		watcher.close();
	});

	it("never marks a build with a change made before it started, while another build ran (Fable FB4)", async () => {
		const { root, watcher } = await watched();
		const contract = join(root, "contracts", "contract.ts");
		const running = watcher.building();
		watcher.mark(contract);
		const later = watcher.snapshot(["@test/d"]);
		watcher.built(script("@test/d", [contract]), watcher.building());
		watcher.applied(["@test/d"], later);
		expect(watcher.value).not.toMatchObject({ dirty: expect.arrayContaining(["@test/d"]) });
		watcher.built(undefined, running);
		watcher.close();
	});

	it("marks a failed build's plugin dirty, a new one's too, and keeps its last successful record", async () => {
		const { root, watcher } = await watched();
		const contract = join(root, "contracts", "contract.ts");
		watcher.built({ kind: "failed", plugin: "@test/f", facet: "worker", errors: ["x"] }, watcher.building());
		expect(watcher.value).toMatchObject({ dirty: ["@test/f"] });
		const snapshot = watcher.snapshot(["@test/f"]);
		watcher.built(script("@test/f", [contract]), watcher.building());
		watcher.applied(["@test/f"], snapshot);
		watcher.built({ kind: "failed", plugin: "@test/f", facet: "worker", errors: ["x"] }, watcher.building());
		watcher.applied(["@test/f"], watcher.snapshot(["@test/f"]));
		watcher.mark(contract);
		expect(watcher.value).toMatchObject({ dirty: ["@test/a", "@test/b", "@test/contracts", "@test/f"] });
		watcher.close();
	});

	it("keeps a change made during a build to a file the build reads first: its mark outlives the build's snapshot", async () => {
		const { root, watcher } = await watched();
		const contract = join(root, "contracts", "contract.ts");
		const snapshot = watcher.snapshot(["@test/c"]);
		const since = watcher.building();
		// Saved after the build read it, before the build said what it read.
		watcher.mark(contract);
		watcher.built(script("@test/c", [contract]), since);
		watcher.applied(["@test/c"], snapshot);
		expect(watcher.value).toMatchObject({ dirty: ["@test/a", "@test/b", "@test/c", "@test/contracts"] });
		// Kept only while a build is under way: a later build is not marked by it.
		const later = watcher.snapshot(["@test/d"]);
		watcher.built(script("@test/d", [contract]), watcher.building());
		watcher.applied(["@test/d"], later);
		expect(watcher.value).not.toMatchObject({ dirty: expect.arrayContaining(["@test/d"]) });
		watcher.close();
	});
});
