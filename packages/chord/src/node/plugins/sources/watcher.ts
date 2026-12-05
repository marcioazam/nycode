// The watcher and its marks (slice 7c §5, slice 12 §4): `fs.watch` on every directory of the plugin roots and the app's
// base code, `node_modules` and `.git` never watched (a directory appearing later gets its watch), marks what changed
// and never applies it. A changed file dirties every plugin whose facets used it (read or copied; changes during a
// build are matched against what it then says it used; a directory removed or replaced dirties what was used beneath
// it), whose directory contains it or which is a single-file plugin of it; a plugin's changed `package.json` asks for
// an install (a discovery that finds its bytes changed asks for it too); a plugin directory, a facet file or a
// single-file plugin's file added or removed asks for discovery again, after which the builds that copied a file of a
// plugin directory gone are marked (`markReaders`); every build discovers again in full anyway (D191: whatever
// discovery would find, a build finds). Base code is compared, not latched (`base.ts`): `base` (the app restarts its
// hosts) names exactly the files that differ from what a running base artifact read, are gone, or are source files new
// in a base directory; checked once when its watch starts and again at each event and sweep, the reads of one path in
// order; following the marks reads nothing (ERNDL-1315), and `changedBase` answers the same files after a sweep of its
// own. A file a base read and a plugin uses marks both. The marks are a JSON watchable; each plugin mark
// records the generation of its latest change (generations only increase), so a change during a build keeps its mark,
// however late an older build's rollout clears. A root the app marks `installed` (shipped with it, changed only by an
// upgrade, which restarts; D26, D210), and a plugin it links to, are never watched. Events are not relied on alone: an
// apply first sweeps what it tracks (`sweep.ts`): it reads every tracked file and compares its bytes with each reader's
// hash (`fingerprints.ts`: a build's, a record's), lists every tracked directory, and marks what changed as its event
// would have, so it sees every save completed before it, also one whose event is not delivered yet or was lost (no
// timestamps); a directory new to it is tracked with the listing that named its files to compare. Nothing under
// `node_modules` or `.git` is tracked or read.

import { type Dirent, existsSync, type FSWatcher, readdirSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withAbortSignal } from "../../../context/index.ts";
import type { JsonValue } from "../../../json.ts";
import { type Batch, Source } from "../../../state/internal.ts";
import { ContentReads, entriesNow, outOfDescriptors } from "../content-reads.ts";
import { type DirectoryState, Fingerprints, listedWithout, UNLISTED } from "../fingerprints.ts";
import type { BaseInputs } from "../scripts/base-inputs.ts";
import { type BuiltFacet, inside } from "../scripts/build.ts";
import { BaseCompare } from "./base.ts";
import {
	type Discovery,
	FACET_EXTENSIONS,
	facetKey,
	facetKeys,
	installedRoot,
	type Plugin,
	type PluginRoot,
	samePlugin,
} from "./discover.ts";
import { IGNORED, identityAt, ignored, isDirectory, real } from "./paths.ts";
import { type Observed, type SweepDeps, sweepPaths } from "./sweep.ts";

/**
 * The marks: plugins to rebuild, plugins to install, whether to discover again, and the base files changed since the
 * start (restart needed), in order: empty when none.
 */
export type PluginsState = {
	readonly dirty: readonly string[];
	readonly install: readonly string[];
	readonly set: boolean;
	readonly base: readonly string[];
};

/** The generation of each dirty plugin's latest change when a build started: what its rollout may clear. */
export type MarkSnapshot = { readonly plugins: ReadonlyMap<string, number> };

/** The generation of the latest change of the plugin set when a discovery started. */
export type DiscoverySnapshot = { readonly set: number };

/** What the watcher watches and how it reports: the roots, the base code, the facet kinds, a failure to watch. */
export type WatcherOptions = {
	/** The plugin roots: watched but those marked `installed` (D26, D210). */
	readonly roots: readonly PluginRoot[];
	/** The server's own base code, files and directories: hashed when the watcher starts, the first base record. */
	readonly base: readonly string[];
	readonly kinds: readonly string[];
	/** The watcher cannot watch (the system's limit): reported once, after which its sweeps alone see changes. */
	readonly failed: (error: unknown) => void;
	/**
	 * Files whose contents could not be read for want of descriptors (the process is out of them elsewhere): their marks
	 * stay as they were and they are read again at the next sweep or event; once per sweep (or comparison).
	 */
	readonly compareFailed: (paths: readonly string[], error: unknown) => void;
};

/** The files an installed root's plugin's facet holds for the sweeps: none (D26). */
const NOTHING_HELD: ReadonlySet<string> = new Set();

/**
 * The watcher and the marks (`state`), a JSON watchable published at most once per microtask turn with changes. It
 * marks for the plugins of the last discovery (`know`) and the files their last builds read (`used`).
 */
export class PluginWatcher extends Source {
	readonly #options: WatcherOptions;
	readonly #roots: readonly string[];
	/** The real paths of the roots marked `installed`: their plugins are never watched or fingerprinted. */
	readonly #installedRoots: ReadonlySet<string>;
	/** The base directories (watched as trees): a source file new in one is named in `base`. */
	readonly #baseDirs: readonly string[];
	/** The base-code comparison and its lone watches (`base.ts`). */
	readonly #baseCompare: BaseCompare;
	/**
	 * The identity (inode and birth time) of each directory watched, by path: an event naming one whose identity is the
	 * same changed its attributes (`fs.watch` reports those as `rename` too), not the directory.
	 */
	readonly #identities = new Map<string, string | undefined>();
	#closed = false;
	/** Aborted at the close: a sweep, and a wait for comparisons under way, end there. */
	readonly #closing = new AbortController();
	/** `#closing`'s signal as a context. */
	readonly #closingContext = withAbortSignal(this.#closing.signal, BACKGROUND_CONTEXT);
	/** Every read of file contents, at most a few descriptors at once. */
	readonly #reads = new ContentReads();
	/** The fingerprints of the base paths (recorded files, the base directories' directories). */
	readonly #baseSeen = new Fingerprints();
	/** The fingerprints of the plugin paths (files builds used, the roots' directories). */
	readonly #pluginSeen = new Fingerprints();
	/** The directories of its trees, tracked (fingerprinted) whether or not watching works. */
	readonly #tracked = new Set<string>();
	/** The trees it watches: the roots, the base code, and plugin directories linked from outside the roots. */
	readonly #trees = new Set<string>();
	/** Its watches, one per directory of its trees. */
	readonly #watchers = new Map<string, FSWatcher>();
	/** A failure to watch was reported (once). */
	#reported = false;
	/** The generation the next change gets: every mark records a newer one than any before it. */
	#generation = 1;
	/** Each dirty plugin's latest change, by generation. */
	readonly #dirty = new Map<string, number>();
	readonly #install = new Set<string>();
	/** The latest change of the plugin set since the last discovery (0: none). */
	#set = 0;
	#discovery: Discovery = { plugins: [], problems: [] };
	/** The last discovery's plugins by name. */
	#plugins = new Map<string, Plugin>();
	/** The files each built facet's last successful build used (its inputs and copies), by `facetKey`. */
	readonly #used = new Map<string, { readonly plugin: string; readonly files: ReadonlySet<string> }>();
	/** The start of each build under way (`building` to `built`), oldest first: changes since the oldest are kept. */
	readonly #starts: number[] = [];
	/** The plugin files changed since the oldest build under way started, oldest first, with each change's generation. */
	readonly #pending: Change[] = [];
	#value: JsonValue | undefined;
	#scheduled = false;

	constructor(options: WatcherOptions, batch: Batch) {
		super(batch);
		this.#options = options;
		// Events name paths under the directories as watched: by their real paths, as discovery names plugins.
		const paths = options.roots.map((root) => real(typeof root === "string" ? root : root.path));
		this.#roots = paths;
		this.#installedRoots = new Set(paths.filter((_, index) => installedRoot(options.roots[index]!)));
		// Base code under `node_modules` or `.git` is installed or not code: never watched, recorded or read (D26).
		const base = options.base.map(real).filter((path) => !ignored(path));
		const baseDirs = base.filter(isDirectory);
		this.#baseDirs = baseDirs;
		this.#baseCompare = new BaseCompare({
			baseDirs,
			reads: this.#reads,
			closingContext: this.#closingContext,
			identities: this.#identities,
			closed: () => this.#closed,
			watchingFailed: () => this.#reported,
			changed: () => this.#changed(),
			mark: (path) => this.mark(path),
			failed: (error) => this.#failed(error),
			reportUnread: (unread, error) => this.#report(unread, error),
			watchTreeDirs: (dir) => this.#watchDirs(dir),
			unwatchTreeDirs: (dir) => this.#unwatchDirs(dir),
		});
		const watched = paths.filter((root) => !this.#installedRoots.has(root) && !ignored(root));
		for (const dir of [...watched, ...baseDirs]) this.#watchTree(dir);
		this.#baseCompare.recordOwn(base);
	}

	get value(): JsonValue {
		this.#value ??= {
			dirty: [...this.#dirty.keys()].sort(),
			install: [...this.#install].sort(),
			set: this.#set > 0,
			base: this.#baseCompare.changedFiles(),
		};
		return this.#value;
	}

	deliver(context: Context): void {
		const value = this.value;
		this.publish(value, [["r", value]], false, context);
	}

	/** Its read limiter: the plugins component's discovery calls take their descriptors from it too (D207). */
	get reads(): ContentReads {
		return this.#reads;
	}

	/** What a discovery that starts now has seen. */
	discoverySnapshot(): DiscoverySnapshot {
		return { set: this.#set };
	}

	/**
	 * The plugins discovery found: marks are for them (the install of a removed one, or of one that is a single file now,
	 * clears); the changes of the plugin set it had seen (`seen`) clear. A discovery that kept a root's last listing (a
	 * call found no descriptor, D207) verified no change of the set: given `undefined`, the set mark stays until a
	 * discovery reads every root.
	 */
	know(discovery: Discovery, seen: DiscoverySnapshot | undefined): void {
		// A discovery ending after the close (its apply abandoned) leaves nothing: no marks, nothing held.
		if (this.#closed) return;
		// A plugin that builds otherwise now (its files moved, another root wins it: `samePlugin`) is dirty; a directory
		// plugin whose `package.json` has other bytes asks for an install (its dependencies may have changed). A single-file
		// plugin has no manifest to install from: one that was a directory plugin loses its install mark.
		const generation = this.#generation++;
		const previous = this.#plugins;
		const plugins = new Map(discovery.plugins.map((plugin) => [plugin.name, plugin]));
		for (const plugin of discovery.plugins) {
			const before = previous.get(plugin.name);
			if (before === undefined) continue;
			if (!samePlugin(before, plugin)) this.#dirty.set(plugin.name, generation);
			if (plugin.layout !== "directory") this.#install.delete(plugin.name);
			else if (before.layout === "directory" && before.manifest !== plugin.manifest) this.#install.add(plugin.name);
		}
		// A facet no longer discovered (its plugin gone, or only its file): what its builds used no longer dirties anything.
		const facets = facetKeys(discovery);
		for (const key of this.#used.keys()) if (!facets.has(key)) this.#forget(key);
		this.#discovery = discovery;
		this.#plugins = plugins;
		if (seen !== undefined && this.#set === seen.set) this.#set = 0;
		// A removed plugin has nothing to install (its directory went, its package.json with it).
		for (const name of this.#install) if (!plugins.has(name)) this.#install.delete(name);
		// A plugin directory linked from outside the roots: a tree of its own (a symlink is not followed).
		const linked = discovery.plugins.filter(
			({ dir, root, layout }) =>
				layout === "directory" &&
				!ignored(dir) &&
				!this.#installedRoots.has(root) &&
				!this.#roots.some((each) => inside(each, dir)),
		);
		for (const { dir } of linked) this.#watchTree(dir);
		for (const tree of this.#trees) {
			const kept =
				this.#roots.includes(tree) || this.#baseDirs.includes(tree) || linked.some((each) => each.dir === tree);
			if (!kept) this.#unwatchTree(tree);
		}
		this.#changed();
	}

	/** Whether plugin `name`'s files are fingerprinted: all but an installed root's (D26: never watched). */
	#fingerprinted(name: string): boolean {
		const plugin = this.#plugins.get(name);
		return plugin === undefined || !this.#installedRoots.has(plugin.root);
	}

	/**
	 * A build starts: from now until it ends (`built`), the changes of plugin files are kept, so that a file it reads
	 * for the first time and that changes before it registers what it read still dirties it. Returns its start.
	 */
	building(): number {
		// Generations only increase: the starts stay sorted.
		this.#starts.push(this.#generation);
		return this.#generation;
	}

	/**
	 * The build that started at `since` ended with `built` (`undefined`: it threw, or a newer build of its facet
	 * started, or its plugin was forgotten): a script's files (inputs and copies) replace its facet's, and a change of
	 * one of its files since it started dirties its plugin at that change's generation; a failed build keeps the last
	 * successful one's record and marks its plugin dirty. The changes no build under way can still need go.
	 */
	built(built: BuiltFacet | undefined, since: number): void {
		this.#starts.splice(this.#starts.indexOf(since), 1);
		// A build ending after the close (its apply abandoned) leaves nothing: no marks, no readers held.
		if (this.#closed) return;
		// A failed build holds a retry mark until an apply ships a successful one, also a new plugin's first (D122).
		if (built?.kind === "failed") {
			this.#dirty.set(built.plugin, this.#generation++);
			this.#changed();
		}
		if (built?.kind === "script") {
			const files = this.#record(built);
			let changed = false;
			for (const change of this.#pending) {
				const { generation } = change;
				if (generation < since || !touches(change, files)) continue;
				if ((this.#dirty.get(built.plugin) ?? 0) < generation) this.#dirty.set(built.plugin, generation);
				changed = true;
			}
			if (changed) this.#changed();
		}
		// What no build under way can still need goes: the changes before the oldest one's start.
		const oldest = this.#starts[0] ?? this.#generation;
		let kept = 0;
		while (kept < this.#pending.length && this.#pending[kept]!.generation < oldest) kept++;
		this.#pending.splice(0, kept);
	}

	/**
	 * Records the files script `built` used (replacing its facet's record), the facet held as the reader of each with
	 * the hash of the bytes it read; returns them.
	 */
	#record(built: Extract<BuiltFacet, { readonly kind: "script" }>): ReadonlySet<string> {
		const key = facetKey(built.plugin, built.facet);
		const hashes = new Map(built.inputs.map(({ file, hash }) => [file, hash]));
		const files = new Set([...hashes.keys(), ...built.copied]);
		const before = this.#used.get(key)?.files;
		// The facet is the reader of its files, each with the hash its build read: a file the last build read too takes
		// the new hash; one only the last read is let go. An installed root's plugin is never fingerprinted (D26): a file
		// it shares with another reader is tracked for that one, and what its facet held while another root won the plugin
		// is let go (D207). A file under `node_modules` (a plugin's dependency) is never read by a sweep.
		const held = this.#fingerprinted(built.plugin) ? files : NOTHING_HELD;
		for (const file of held) if (!ignored(file)) this.#pluginSeen.holdFile(file, key, hashes.get(file));
		for (const file of before ?? []) if (!held.has(file)) this.#pluginSeen.releaseFile(file, key);
		this.#used.set(key, { plugin: built.plugin, files });
		return files;
	}

	/**
	 * After a discovery, marks dirty and returns the plugins whose last successful build copied a file of a plugin
	 * directory `before` had and `now` has not (a contract copied by relative path, its plugin gone): their code is no
	 * longer the app's. A single-file plugin has no directory of its own.
	 */
	markReaders(before: Iterable<Plugin>, now: readonly Plugin[]): string[] {
		const dirs = new Set(now.map(directoryOf));
		const gone: string[] = [];
		for (const plugin of before) {
			const dir = directoryOf(plugin);
			if (dir !== undefined && !dirs.has(dir)) gone.push(dir);
		}
		if (gone.length === 0) return [];
		// Only when a plugin directory went: a walk of what every facet read.
		const readers = new Set<string>();
		for (const { plugin, files } of this.#used.values()) {
			// A plugin already marked by one of its facets needs no walk of its others.
			if (!readers.has(plugin) && readsIn(files, gone)) readers.add(plugin);
		}
		if (readers.size > 0) {
			const generation = this.#generation++;
			for (const name of readers) this.#dirty.set(name, generation);
			this.#changed();
		}
		return [...readers].sort();
	}

	/** Gives each of `names` a retry mark unless it has one already (a newer mark is kept). */
	retry(names: readonly string[]): void {
		let changed = false;
		for (const name of names) {
			if (this.#dirty.has(name)) continue;
			this.#dirty.set(name, this.#generation++);
			changed = true;
		}
		if (changed) this.#changed();
	}

	/** The marks a build of `names` starts from: each one's latest change. */
	snapshot(names: Iterable<string>): MarkSnapshot {
		const plugins = new Map<string, number>();
		for (const name of names) plugins.set(name, this.#dirty.get(name) ?? 0);
		return { plugins };
	}

	/** `names` were applied everywhere: their marks clear unless a change came after `snapshot`. */
	applied(names: Iterable<string>, snapshot: MarkSnapshot): void {
		for (const name of names) {
			const latest = this.#dirty.get(name);
			if (latest !== undefined && latest <= (snapshot.plugins.get(name) ?? 0)) this.#dirty.delete(name);
		}
		this.#changed();
	}

	/** Plugin `name`'s dependencies were installed: its install mark clears and it is dirty (its packages changed). */
	installed(name: string): void {
		this.#install.delete(name);
		this.#dirty.set(name, this.#generation++);
		this.#changed();
	}

	/** Plugins were installed into a root: discovery runs at the next build (without waiting for the watch's events). */
	added(): void {
		this.#set = this.#generation++;
		this.#changed();
	}

	/**
	 * Adds the record of a running base artifact (a base bundle's `inputs`): `base` names each of its files that differs
	 * from it. Each file's directory is watched alone (not its tree), then every file is compared once (an edit since the
	 * build has no later event); files under ignored directories are skipped. Settles once those first comparisons did:
	 * `base` then knows the record.
	 */
	recordBase(inputs: BaseInputs): Promise<void> {
		return this.#baseCompare.recordBase(inputs);
	}

	/**
	 * The base files that differ now (changed or gone) and the source files new in a base directory, in order, after a
	 * sweep of the base paths (`sweepBase`: every save completed before the call counts) and the comparisons it and events
	 * started. Rejects at `context`'s abort, and at the close while its sweep runs; a close after its sweep ends its wait
	 * for the comparisons under way and it answers what the comparisons that finished before the close found (one still
	 * reading is dropped); called once closed, it answers what the watcher knew at its close, reading nothing.
	 */
	async changedBase(context: Context): Promise<readonly string[]> {
		context.abortSignal?.throwIfAborted();
		if (this.#closed) return this.#baseCompare.changedFiles();
		await this.sweepBase(context);
		return awaitWithContext(this.changedBaseNow(), context);
	}

	/**
	 * The base files `changedBase` names, once the comparisons under way ended (or the watcher closed), without a sweep:
	 * for an apply whose own sweep came first (`Plugins.apply`).
	 */
	async changedBaseNow(): Promise<readonly string[]> {
		await this.#baseCompare.settled();
		return this.#baseCompare.changedFiles();
	}

	/**
	 * Reads every path it tracks (the recorded base files, the files builds used) and lists every tracked directory, and
	 * marks what changed as the event would have: an apply's first step, so it sees every save completed before it
	 * whether or not its event was delivered (what discovery reads, the apply discovers again itself). Rejects at
	 * `context`'s abort or the close, reads still waiting dropped, nothing marked (a base comparison a finished read
	 * settled stands).
	 */
	async sweep(context: Context): Promise<void> {
		await sweepPaths(
			this.#sweepDeps(),
			[this.#baseSeen, this.#pluginSeen],
			withAbortSignal(this.#closing.signal, context),
		);
	}

	/** `sweep` over the base paths only (`changedBase`): the recorded base files and the base directories. */
	async sweepBase(context: Context): Promise<void> {
		await sweepPaths(this.#sweepDeps(), [this.#baseSeen], withAbortSignal(this.#closing.signal, context));
	}

	/** The seams the sweep pipeline (`sweep.ts`) uses, the same object every time. */
	#sweepDeps(): SweepDeps {
		this.#sweepDepsCache ??= {
			reads: this.#reads,
			tracked: this.#tracked,
			closed: () => this.#closed,
			comparedHere: (path) => this.#baseCompare.comparedHere(path),
			knownBaseFiles: () => this.#baseCompare.knownFiles(),
			compare: (path, context) => this.#baseCompare.compare(path, context),
			track: (observed) => this.#track(observed),
			markPlugins: (path) => this.#markPlugins(path),
			reportUnread: (paths, error) => this.#report(paths, error),
		};
		return this.#sweepDepsCache;
	}

	#sweepDepsCache: SweepDeps | undefined;

	/** Reports `unread` paths (no descriptor to read them), once, unless there are none or the watcher closed. */
	#report(unread: Iterable<string>, error: unknown): void {
		const paths = [...unread].sort();
		if (paths.length > 0 && !this.#closed) this.#options.compareFailed(paths, error);
	}

	/**
	 * Marks what a change of the file or directory at `path` (absolute) asks for: base code is compared, and a plugin
	 * it is in or a facet used is dirty (a file a base read and a plugin uses marks both).
	 */
	mark(path: string): void {
		if (ignored(path)) return;
		if (this.#baseCompare.isBase(path)) this.#baseCompare.compareAt(path);
		this.#markPlugins(path);
	}

	/** Marks what a change at `path` asks of the plugins (`#markPlugin`), unless it lies under an ignored directory. */
	#markPlugins(path: string): void {
		if (!ignored(path) && this.#markPlugin(path, this.#generation++)) this.#changed();
	}

	/**
	 * Stops watching; a sweep and a wait for comparisons under way end, what comparisons read later is dropped, and the
	 * tracked paths go (a closed watcher answers what it knew).
	 */
	close(): void {
		this.#closed = true;
		this.#closing.abort(new Error("plugins: the watcher closed"));
		this.#stopWatching();
		this.#identities.clear();
		this.#trees.clear();
		this.#tracked.clear();
		this.#baseSeen.clear();
		this.#pluginSeen.clear();
		this.#baseCompare.close();
	}

	/** How many paths a sweep reads: every recorded base file, file a reader holds and directory it tracks. */
	get tracked(): number {
		return this.#baseCompare.recordedCount + this.#baseSeen.size + this.#pluginSeen.size;
	}

	/** Closes every `fs.watch` (the close, or watching failed: the sweeps still see changes). */
	#stopWatching(): void {
		for (const watcher of this.#watchers.values()) watcher.close();
		this.#watchers.clear();
		this.#baseCompare.stopWatching();
	}

	/**
	 * A change under a root, at `generation`: in a plugin's directory, it dirties that plugin (and asks for an install
	 * for its `package.json`, for discovery for a facet file at its top); a single-file
	 * plugin's file dirties it (and asks for discovery when it is gone); elsewhere under a root (a directory or a
	 * single-file plugin's file added or removed, a directory that is no plugin yet), discovery; every plugin whose
	 * facets read the file is dirty too. Whether it marked anything.
	 */
	#markPlugin(path: string, generation: number): boolean {
		let marked = true;
		const plugin = this.#discovery.plugins.find((each) => owns(each, path));
		if (plugin === undefined) {
			// A root itself (made again) or anything under one.
			if (this.#roots.some((root) => root === path || inside(root, path))) this.#set = generation;
			else marked = false;
		} else if (plugin.layout === "file") {
			if (!existsSync(path)) this.#set = generation;
			this.#dirty.set(plugin.name, generation);
		} else if (path === join(plugin.dir, "package.json")) {
			// Its metadata: every build discovers again (D191).
			this.#install.add(plugin.name);
		} else {
			if (path === plugin.dir || (dirname(path) === plugin.dir && this.#isFacetFile(basename(path)))) {
				this.#set = generation;
			}
			this.#dirty.set(plugin.name, generation);
		}
		for (const { plugin: user, files } of this.#used.values()) {
			if (!files.has(path)) continue;
			this.#dirty.set(user, generation);
			marked = true;
		}
		if (this.#starts.length > 0) this.#pending.push({ kind: "file", path, generation });
		return marked;
	}

	/** Drops facet `key`'s record of what it used; its files' fingerprints are let go. */
	#forget(key: string): void {
		const used = this.#used.get(key);
		if (used === undefined) return;
		this.#used.delete(key);
		for (const file of used.files) this.#pluginSeen.releaseFile(file, key);
	}

	/** Whether `file` (at a plugin's top) is named as a facet file of one of the app's kinds. */
	#isFacetFile(file: string): boolean {
		return this.#options.kinds.some((kind) => FACET_EXTENSIONS.some((extension) => file === `${kind}${extension}`));
	}

	/** Watches the tree at `dir` (once): it and every directory under it but ignored ones; a missing one is skipped. */
	#watchTree(dir: string): void {
		if (this.#trees.has(dir)) return;
		this.#trees.add(dir);
		this.#watchDirs(dir);
		// The tree's own directory stays tracked while it is missing (a hold of its own, which keeps what another hold
		// saw: a directory tracked by another tree too keeps its listing): a sweep sees it come (back).
		this.#seenOf(dir).anchorDirectory(dir);
	}

	/** Stops watching the tree at `dir`. */
	#unwatchTree(dir: string): void {
		this.#trees.delete(dir);
		this.#unwatchDirs(dir);
		this.#seenOf(dir).releaseDirectory(dir);
	}

	/**
	 * Tracks `dir` and, walking down, every directory under it but ignored ones (each not tracked yet), synchronously (the
	 * start, an event): each watched (unless watching failed) and fingerprinted with its entries as listed here (the
	 * sweep's view, whether or not events come). One it finds no descriptor to list is tracked unlisted: the next sweep
	 * lists it.
	 */
	#watchDirs(dir: string): void {
		if (this.#tracked.has(dir) || this.#closed) return;
		this.#watchDir(dir);
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch (error) {
			if (outOfDescriptors(error)) {
				this.#adopt(dir, UNLISTED);
				return;
			}
			// Missing or removed meanwhile: its parent's event or listing says so.
			this.#watchers.get(dir)?.close();
			this.#watchers.delete(dir);
			return;
		}
		const directories = new Set(entries.filter((entry) => entry.isDirectory()).map(({ name }) => name));
		// Listed once: the sweep's view of its entries is this listing (a directory gone meanwhile has no identity).
		const identity = identityAt(dir) ?? "";
		this.#adopt(dir, { kind: "listed", identity, entries: entriesNow(dir, entries), directories });
		for (const name of directories) if (!IGNORED.has(name)) this.#watchDirs(join(dir, name));
	}

	/** Watches tree directory `dir` (once, unless watching failed); a failure other than a missing one is reported. */
	#watchDir(dir: string): void {
		if (this.#watchers.has(dir) || this.#reported) return;
		let watcher: FSWatcher;
		try {
			watcher = watch(dir, (_event, file) => {
				if (file !== null) this.#changedIn(join(dir, file));
			});
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#failed(error);
			return;
		}
		watcher.on("error", (error) => this.#failed(error));
		this.#watchers.set(dir, watcher);
	}

	/** The fingerprints a tree directory belongs to: the base paths' inside a base directory, else the plugin paths'. */
	#seenOf(dir: string): Fingerprints {
		return this.#baseCompare.inBaseDir(dir) ? this.#baseSeen : this.#pluginSeen;
	}

	/**
	 * An event for `path` in a watched directory: a directory gets its watches (renewed when it is another directory than
	 * the one watched: removed and made again, its old watches dead, its inode possibly reused), a removed one loses
	 * them; marked.
	 */
	#changedIn(path: string): void {
		this.#retrack(path);
		this.mark(path);
	}

	/**
	 * The tracking of `path` after a change there: a directory gets its watches (renewed when it is another directory
	 * than the one watched), a removed one loses them; what was used beneath one removed or replaced is marked.
	 */
	#retrack(path: string): void {
		const name = basename(path);
		if (!IGNORED.has(name)) {
			if (isDirectory(path)) {
				if (this.#tracked.has(path) && this.#replaced(path)) {
					this.#unwatchDirs(path);
					this.#markBeneath(path);
				}
				this.#watchDirs(path);
			} else if (this.#tracked.has(path)) {
				this.#unwatchDirs(path);
				this.#markBeneath(path);
			}
		}
	}

	/** Whether the directory at `path` is not the one tracked there (created, removed, or another one now). */
	#replaced(path: string): boolean {
		return identityAt(path) !== this.#identities.get(path);
	}

	/**
	 * The watched directory at `path` was removed or replaced (moved aside, another moved in): every file beneath it
	 * may be another now, so every facet that used one is dirty, and so is a build under way that will say it did. Only
	 * for a directory's own event: an ordinary file write matches its path alone.
	 */
	#markBeneath(path: string): void {
		if (ignored(path)) return;
		const generation = this.#generation++;
		const change: Change = { kind: "beneath", path, generation };
		for (const { plugin, files } of this.#used.values())
			if (touches(change, files)) this.#dirty.set(plugin, generation);
		if (this.#starts.length > 0) this.#pending.push(change);
		this.#changed();
	}

	/**
	 * Stops tracking `dir` and the directories under it (it was removed, or its tree is not watched any more): their
	 * watches close, their fingerprints go.
	 */
	#unwatchDirs(dir: string): void {
		for (const tracked of this.#tracked) {
			if (tracked !== dir && !inside(dir, tracked)) continue;
			this.#watchers.get(tracked)?.close();
			this.#watchers.delete(tracked);
			this.#identities.delete(tracked);
			this.#seenOf(tracked).releaseDirectory(tracked);
			this.#tracked.delete(tracked);
		}
	}

	/**
	 * Watching failed: reported once; every watch stops, and changes are seen by the sweeps alone (an apply still finds
	 * every save before it).
	 */
	#failed(error: unknown): void {
		this.#stopWatching();
		if (this.#reported) return;
		this.#reported = true;
		this.#options.failed(error);
	}

	/**
	 * Tracks what a sweep observed, with its marks: a directory gone or replaced stops being tracked, beneath it marked
	 * (as its event would); a directory new to the watcher is watched and tracked as it was seen.
	 */
	#track(observed: Observed): void {
		for (const dir of observed.stale) {
			if (!this.#tracked.has(dir)) continue;
			this.#unwatchDirs(dir);
			this.#markBeneath(dir);
		}
		for (const [dir, seen] of observed.adopt)
			this.#adopt(dir, seen.kind === "listed" ? listedWithout(dir, seen, observed.omitted) : seen);
	}

	/** Watches and tracks directory `dir` of a tree, as `seen` (not tracked yet). */
	#adopt(dir: string, seen: DirectoryState): void {
		if (this.#tracked.has(dir)) return;
		this.#watchDir(dir);
		this.#tracked.add(dir);
		this.#identities.set(dir, seen.kind === "listed" ? seen.identity : undefined);
		this.#seenOf(dir).holdDirectory(dir, seen);
	}

	/** The marks changed: one publication per microtask turn while someone watches or derives from them. */
	#changed(): void {
		this.#value = undefined;
		if (this.#scheduled || (!this.watched && this.dependents.size === 0)) return;
		this.#scheduled = true;
		queueMicrotask(() => {
			this.#scheduled = false;
			this.batch.within(() => this.changed(), BACKGROUND_CONTEXT);
		});
	}
}

/** A change of a plugin file at `path`, or of everything beneath the directory at `path`, at `generation`. */
type Change = { readonly kind: "file" | "beneath"; readonly path: string; readonly generation: number };

/** Whether `change` concerns one of `files`. */
function touches(change: Change, files: ReadonlySet<string>): boolean {
	return change.kind === "file" ? files.has(change.path) : readsIn(files, [change.path]);
}

/** Whether one of `files` lies in one of `dirs`. */
function readsIn(files: ReadonlySet<string>, dirs: readonly string[]): boolean {
	for (const file of files) for (const dir of dirs) if (inside(dir, file)) return true;
	return false;
}

/** The directory of `plugin` when it is a directory plugin; `undefined` for a single-file plugin. */
function directoryOf(plugin: Plugin): string | undefined {
	return plugin.layout === "directory" ? plugin.dir : undefined;
}

/** Whether `path` is `plugin`'s: in its directory, or one of a single-file plugin's files. */
function owns(plugin: Plugin, path: string): boolean {
	if (plugin.layout === "file") return Object.values(plugin.facets).includes(path);
	return plugin.dir === path || inside(plugin.dir, path);
}
