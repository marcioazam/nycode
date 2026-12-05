// The watcher tests' fixtures: a watched root with two plugins, a watcher that cannot watch or one keeping failed
// reads, a build's record with the bytes as they are now, and the process's own holds and inotify watches (Linux).

import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import { type BuiltFacet, discoverPlugins } from "../../../../../src/node/plugins/index.ts";
import { contentHash } from "../../../../../src/node/plugins/scripts/base-inputs.ts";
import { PluginWatcher } from "../../../../../src/node/plugins/sources/watcher.ts";
import { Batch } from "../../../../../src/state/internal.ts";
import { KINDS, settleFileEvents, tempRoot, writePlugin } from "../../support.ts";

/** A root with plugins `a` (worker), `b` (server) and the contracts fixture, a base directory, and a watcher of both. */
export async function watched() {
	const root = await realpath(await tempRoot(["contracts"]));
	const base = await realpath(await tempRoot());
	await writePlugin(root, "a", "@test/a", { "worker.ts": "", "own.ts": "" });
	await writePlugin(root, "b", "@test/b", { "server.ts": "" });
	await settleFileEvents();
	const failures: unknown[] = [];
	const watcher = new PluginWatcher(
		{ roots: [root], base: [base], kinds: KINDS, failed: (error) => failures.push(error), compareFailed: () => {} },
		new Batch(() => {}, undefined),
	);
	const discovery = await discoverPlugins([root], { kinds: KINDS }, context);
	watcher.know(discovery, watcher.discoverySnapshot());
	const contract = join(root, "contracts", "contract.ts");
	const used = (plugin: string, facet: string, files: readonly string[]): BuiltFacet => ({
		kind: "script",
		plugin,
		facet,
		source: "",
		digest: "",
		inputs: files.map((file) => ({ file, hash: "" })),
		copied: [contract],
		assets: [],
	});
	watcher.built(used("@test/a", "worker", [join(root, "a", "worker.ts"), contract]), watcher.building());
	watcher.built(used("@test/b", "server", [join(root, "b", "server.ts"), contract]), watcher.building());
	await settleFileEvents();
	return { root, base, watcher, failures };
}

/** A watcher of `roots` and `base` (files or directories) whose reads failing for descriptors are kept. */
export function quiet(roots: readonly string[], base: readonly string[]) {
	const unread: { paths: readonly string[]; error: unknown }[] = [];
	const watcher = new PluginWatcher(
		{
			roots,
			base,
			kinds: KINDS,
			failed: () => {},
			compareFailed: (paths, error) => unread.push({ paths, error }),
		},
		new Batch(() => {}, undefined),
	);
	return { watcher, unread };
}

/** Marks plugin `name`'s `facet` as built from `files` with their bytes now (a real build's record). */
export async function builtFrom(watcher: PluginWatcher, name: string, facet: string, files: readonly string[]) {
	const since = watcher.building();
	const inputs = await Promise.all(files.map(async (file) => ({ file, hash: contentHash(await readFile(file)) })));
	watcher.built(
		{
			kind: "script",
			plugin: name,
			facet,
			source: "",
			digest: "",
			inputs,
			copied: [],
			assets: [],
		},
		since,
	);
}

/** The hash a base record keeps for a file holding `text`. */
export function hashOf(text: string): string {
	return contentHash(new TextEncoder().encode(text));
}

/** Whether this process has the file at `path` open (Linux: the links in `/proc/self/fd`). */
export function selfHolds(path: string): boolean {
	return readdirSync("/proc/self/fd").some((fd) => {
		try {
			return readlinkSync(`/proc/self/fd/${fd}`) === path;
		} catch {
			return false;
		}
	});
}

/** The inotify watches this process holds (Linux): one line per watch in its inotify descriptors' fdinfo. */
export function inotifyWatches(): number {
	let count = 0;
	for (const fd of readdirSync("/proc/self/fdinfo")) {
		try {
			count += readFileSync(`/proc/self/fdinfo/${fd}`, "utf8")
				.split("\n")
				.filter((line) => line.startsWith("inotify wd:")).length;
		} catch {
			// Closed meanwhile.
		}
	}
	return count;
}
