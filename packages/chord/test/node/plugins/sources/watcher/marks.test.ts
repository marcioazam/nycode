// The watcher's dirty, install and set marks from changed files: facets' inputs, plugin directories, real
// file events, single-file plugins, node_modules and .git ignored, and link loops (slices 7c §5 and 12 §4).

import type * as Fs from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { realpath, rm, symlink, writeFile } from "node:fs/promises";
import type * as Path from "node:path";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import { discoverPlugins } from "../../../../../src/node/plugins/index.ts";
import { PluginWatcher } from "../../../../../src/node/plugins/sources/watcher.ts";
import { Batch } from "../../../../../src/state/internal.ts";
import { changesOf, delivered } from "../../../../support/observation.ts";
import { waitFor } from "../../../../waiting/wait-for.ts";
import { KINDS, tempRoot, writeFiles, writePlugin } from "../../support.ts";
import { hashOf, inotifyWatches, watched } from "./helpers.ts";
import type * as MockFs from "./mock-fs.ts";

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

describe("the watcher's marks", () => {
	it("dirties every plugin whose facets used a changed file, and the plugin whose directory contains it", async () => {
		const { root, watcher } = await watched();
		watcher.mark(join(root, "contracts", "contract.ts"));
		expect(watcher.value).toEqual({
			dirty: ["@test/a", "@test/b", "@test/contracts"],
			install: [],
			set: false,
			base: [],
		});
		watcher.close();
	});

	it("dirties the plugin of a file no facet read yet; asks for an install for a package.json", async () => {
		const { root, watcher } = await watched();
		watcher.mark(join(root, "a", "new.ts"));
		watcher.mark(join(root, "b", "package.json"));
		expect(watcher.value).toEqual({ dirty: ["@test/a"], install: ["@test/b"], set: false, base: [] });
		// Installed: the mark clears, and the plugin is dirty (its packages changed).
		watcher.installed("@test/b");
		expect(watcher.value).toEqual({ dirty: ["@test/a", "@test/b"], install: [], set: false, base: [] });
		watcher.close();
	});

	it("asks for discovery for a directory under a root and a facet file at a plugin's top; base for base code", async () => {
		const { root, base, watcher } = await watched();
		watcher.mark(join(root, "c"));
		expect(watcher.value).toMatchObject({ set: true, dirty: [] });
		const seen = watcher.discoverySnapshot();
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), seen);
		expect(watcher.value).toMatchObject({ set: false });
		watcher.mark(join(root, "b", "web.tsx"));
		expect(watcher.value).toMatchObject({ set: true, dirty: ["@test/b"] });
		await writeFile(join(base, "core.ts"), "export {};");
		watcher.mark(join(base, "core.ts"));
		await waitFor(() => expect(watcher.value).toMatchObject({ base: [join(base, "core.ts")] }));
		watcher.close();
	});

	it("compares a recorded base file, not its siblings; never under node_modules", async () => {
		const { base, watcher } = await watched();
		const elsewhere = await realpath(await tempRoot());
		await writeFiles(elsewhere, { "entry.ts": "", "sibling.ts": "", "node_modules/react/index.js": "" });
		watcher.recordBase(
			new Map([
				[join(elsewhere, "entry.ts"), hashOf("")],
				[join(elsewhere, "node_modules", "react", "index.js"), hashOf("")],
			]),
		);
		await writeFile(join(elsewhere, "sibling.ts"), "export {};");
		await writeFile(join(elsewhere, "node_modules", "react", "index.js"), "export {};");
		watcher.mark(join(elsewhere, "sibling.ts"));
		watcher.mark(join(elsewhere, "node_modules", "react", "index.js"));
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(watcher.value).toMatchObject({ base: [] });
		// A real event on the file: its directory is watched.
		await writeFile(join(elsewhere, "entry.ts"), "export {};");
		await waitFor(() => expect(watcher.value).toMatchObject({ base: [join(elsewhere, "entry.ts")] }));
		expect(base).not.toBe(elsewhere);
		watcher.close();
	});

	it("ignores node_modules and .git", async () => {
		const { root, watcher } = await watched();
		watcher.mark(join(root, "a", "node_modules", "x", "index.js"));
		watcher.mark(join(root, "a", ".git", "HEAD"));
		expect(watcher.value).toEqual({ dirty: [], install: [], set: false, base: [] });
		watcher.close();
	});

	it("keeps the mark of a change during a build: only an unchanged mark clears when applied", async () => {
		const { root, watcher } = await watched();
		watcher.mark(join(root, "a", "own.ts"));
		const snapshot = watcher.snapshot(["@test/a"]);
		// Saved again while the build runs.
		watcher.mark(join(root, "a", "own.ts"));
		watcher.applied(["@test/a"], snapshot);
		expect(watcher.value).toMatchObject({ dirty: ["@test/a"] });
		watcher.applied(["@test/a"], watcher.snapshot(["@test/a"]));
		expect(watcher.value).toMatchObject({ dirty: [] });
		// A discovery that started before a change of the set keeps `set`.
		const seen = watcher.discoverySnapshot();
		watcher.mark(join(root, "d"));
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), seen);
		expect(watcher.value).toMatchObject({ set: true });
		watcher.close();
	});

	it("marks from real file events, publishing the marks to a watch", async () => {
		const { root, watcher } = await watched();
		const changes = changesOf(await watcher.watch(context));
		await writeFile(join(root, "a", "node_modules-free.ts"), "export {};");
		await writeFiles(join(root, "b", "node_modules", "pkg"), { "index.js": "" });
		await waitFor(() => expect(watcher.value).toMatchObject({ dirty: ["@test/a"] }));
		await delivered();
		expect(changes.at(-1)).toMatchObject({ kind: "value", value: { dirty: ["@test/a"] } });
		watcher.close();
	});
});

describe("the watcher and single-file plugins (slice 12 §4)", () => {
	it("dirties a single-file plugin for a change of its file; a file appearing or disappearing at a root's top sets set", async () => {
		const { root, watcher } = await watched();
		await writeFiles(root, { "hello.server.ts": "" });
		// The write's own event is taken before the snapshot (under load it could come during the discovery below and
		// mark `set` after it, as a later change would).
		await waitFor(() => expect(watcher.value).toMatchObject({ set: true }));
		watcher.mark(join(root, "hello.server.ts"));
		expect(watcher.value).toMatchObject({ set: true, dirty: [] });
		const seen = watcher.discoverySnapshot();
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), seen);
		expect(watcher.value).toMatchObject({ set: false, dirty: [] });
		// Its own file: only it is dirty (not every plugin of the root its directory is).
		watcher.mark(join(root, "hello.server.ts"));
		expect(watcher.value).toMatchObject({ set: false, dirty: ["hello"] });
		await writeFiles(root, { "hello.web.tsx": "" });
		watcher.mark(join(root, "hello.web.tsx"));
		expect(watcher.value).toMatchObject({ set: true });
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), watcher.discoverySnapshot());
		await rm(join(root, "hello.server.ts"));
		watcher.mark(join(root, "hello.server.ts"));
		expect(watcher.value).toMatchObject({ set: true, dirty: ["hello"] });
		watcher.close();
	});
});

describe("the watcher, fix round 1", () => {
	it("never lets an older build's applied snapshot clear a newer edit's mark (Astra)", async () => {
		const { root, watcher } = await watched();
		const file = join(root, "a", "own.ts");
		watcher.mark(file);
		const first = watcher.snapshot(["@test/a"]);
		watcher.mark(file);
		const second = watcher.snapshot(["@test/a"]);
		watcher.applied(["@test/a"], second);
		expect(watcher.value).toMatchObject({ dirty: [] });
		watcher.mark(file);
		watcher.applied(["@test/a"], first);
		expect(watcher.value).toMatchObject({ dirty: ["@test/a"] });
		watcher.close();
	});

	it("drops the install mark of a plugin the next discovery no longer has (example 38)", async () => {
		const { root, watcher } = await watched();
		watcher.mark(join(root, "b", "package.json"));
		expect(watcher.value).toMatchObject({ install: ["@test/b"] });
		await rm(join(root, "b"), { recursive: true });
		const seen = watcher.discoverySnapshot();
		watcher.know(await discoverPlugins([root], { kinds: KINDS }, context), seen);
		expect(watcher.value).toMatchObject({ install: [] });
		watcher.close();
	});

	it.skipIf(process.platform !== "linux")(
		"puts no watch on node_modules or .git (Opus N2): 200 packages add no inotify watch",
		async () => {
			const root = await realpath(await tempRoot());
			const dir = await writePlugin(root, "a", "@test/a", { "worker.ts": "" });
			for (let i = 0; i < 200; i++)
				await writeFiles(join(dir, "node_modules", `pkg${i}`, "lib"), { "index.js": "" });
			await writeFiles(join(dir, ".git", "objects"), { x: "" });
			const before = inotifyWatches();
			const watcher = new PluginWatcher(
				{ roots: [root], base: [], kinds: KINDS, failed: () => {}, compareFailed: () => {} },
				new Batch(() => {}, undefined),
			);
			// The root and the plugin's directory.
			expect(inotifyWatches() - before).toBe(2);
			watcher.close();
		},
	);

	it("watches a directory that appears later, and marks the files in it", async () => {
		const { root, watcher } = await watched();
		await writeFiles(join(root, "a", "lib"), { "first.ts": "" });
		await waitFor(() => expect(watcher.value).toMatchObject({ dirty: ["@test/a"] }));
		watcher.applied(["@test/a"], watcher.snapshot(["@test/a"]));
		await writeFile(join(root, "a", "lib", "second.ts"), "export {};");
		await waitFor(() => expect(watcher.value).toMatchObject({ dirty: ["@test/a"] }));
		watcher.close();
	});
});

describe("the watcher and links", () => {
	it("survives a link loop created under a root (its stat never escapes the callback) and still marks it (Sol)", async () => {
		const { root, watcher } = await watched();
		await symlink("loop", join(root, "a", "loop"));
		await waitFor(() => expect(watcher.value).toMatchObject({ dirty: ["@test/a"] }));
		watcher.close();
	});
});
