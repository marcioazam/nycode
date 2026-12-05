// The base-code comparison and its lone watches: what each running base artifact read (each record, the server's own
// first) against the bytes there now — `base` names what differs, is gone, or is a source file new in a base directory —
// and the watches of the recorded files' directories outside the base trees, renewed when an entry on the way is
// created, removed, moved or replaced.

import { type FSWatcher, watch } from "node:fs";
import { dirname, extname, join } from "node:path";
import { awaitWithContext, type Context } from "../../../context/index.ts";
import type { ContentRead, ContentReads } from "../content-reads.ts";
import type { BaseInputs } from "../scripts/base-inputs.ts";
import { inside } from "../scripts/build.ts";
import { hashNow, identityAt, ignored, NOT_A_FILE, real, SOURCE_EXTENSIONS, sourceFiles } from "./paths.ts";

/** What the base comparison needs of the watcher it serves, each a narrow seam, none reaching into it. */
export type BaseCompareDeps = {
	/** The base directories (watched as trees): a source file new in one is named in `base`. */
	readonly baseDirs: readonly string[];
	/** Every read of file contents, at most a few descriptors at once. */
	readonly reads: ContentReads;
	/** The close as a context: comparisons under way end there. */
	readonly closingContext: Context;
	/**
	 * The identity of each directory watched, by path, shared with the tree watches: an event naming one whose identity
	 * is the same changed its attributes (`fs.watch` reports those as `rename` too), not the directory.
	 */
	readonly identities: Map<string, string | undefined>;
	readonly closed: () => boolean;
	/** Watching failed (reported once): no new watch starts. */
	readonly watchingFailed: () => boolean;
	/** The marks changed: one publication per microtask turn. */
	readonly changed: () => void;
	/** Marks what a change of the file or directory at `path` asks of the plugins. */
	readonly mark: (path: string) => void;
	/** A watch failed. */
	readonly failed: (error: unknown) => void;
	/** Reports paths left unread for want of descriptors, once per sweep or comparison. */
	readonly reportUnread: (paths: readonly string[], error: unknown) => void;
	/** Tracks and watches the directories of base directory `dir`'s tree. */
	readonly watchTreeDirs: (dir: string) => void;
	/** Stops tracking the directories of base directory `dir`'s tree. */
	readonly unwatchTreeDirs: (dir: string) => void;
};

/**
 * The base records and what they are compared against (`changedBase`'s answer): each recorded file read in order with
 * its other reads, differing while any record has other bytes for it or it is gone, new while it is a source file in a
 * base directory the start's inventory lacks.
 */
export class BaseCompare {
	readonly #deps: BaseCompareDeps;
	/** What each running base artifact read: each file's bytes' hash, by real path (the server's own first). */
	readonly #records: BaseInputs[] = [];
	/** The server's own record: `base`'s files and the source files of its directories at start (their inventory). */
	#own: BaseInputs = new Map();
	/** Every file a record names. */
	readonly #recorded = new Set<string>();
	/** The recorded files that differ now (changed or gone): named in `base`. */
	readonly #differing = new Set<string>();
	/** The source files new in a base directory (not in the start's inventory): named in `base`. */
	readonly #added = new Set<string>();
	/**
	 * `#differing` and `#added` in order, each file once: the marks' `base` and `changedBase`'s answer, one array shared
	 * with every reader and never mutated, kept until a comparison makes a file enter or leave it (a change of plugin
	 * marks only, or of why a file is named, keeps it).
	 */
	#base: string[] | undefined;
	/**
	 * The base files whose last comparison found no descriptor to read them: compared again by every sweep until one
	 * answers (a source file new in a base directory has nothing else that brings it back once its listing is taken).
	 */
	readonly #unverified = new Set<string>();
	/** Each path's comparison under way: the next one runs after it (the latest read decides). */
	readonly #comparing = new Map<string, Promise<unknown>>();
	/** Where base code lives: the base directories and the directories of recorded files outside them. */
	readonly #locations = new Set<string>();
	/** The locations and every ancestor of theirs: an entry there created, removed, moved or replaced concerns base code. */
	readonly #anchored = new Set<string>();
	/**
	 * The directories watched alone for base code: the recorded files' directories outside the base directories, and
	 * every existing ancestor of a location (its replacement or move is an event of its parent's watch).
	 */
	readonly #baseWatchers = new Map<string, FSWatcher>();
	/** Entries on the way to base code replaced since the last renewal: one renewal per burst of events. */
	readonly #renamed = new Set<string>();
	#renewing = false;

	constructor(deps: BaseCompareDeps) {
		this.#deps = deps;
	}

	/**
	 * Records the server's own base code `base` (files and the source files of directories), after their watches: the
	 * bytes Node loaded, as far as a read now can tell (an edit between Node's load and this read is not seen).
	 */
	recordOwn(base: readonly string[]): void {
		const files = base.flatMap((path) => (this.#deps.baseDirs.includes(path) ? sourceFiles(path) : [path]));
		for (const dir of this.#deps.baseDirs) this.#locate(dir);
		for (const file of files) this.#locate(dirname(file));
		const record = new Map<string, string>();
		for (const file of files) {
			const hash = hashNow(file);
			if (hash !== undefined) record.set(file, hash);
		}
		this.#records.push(record);
		for (const path of record.keys()) this.#recorded.add(path);
		this.#own = record;
	}

	/**
	 * Adds the record of a running base artifact (a base bundle's `inputs`): `base` names each of its files that differs
	 * from it. Each file's directory is watched alone (not its tree), then every file is compared once (an edit since the
	 * build has no later event); files under ignored directories are skipped. Settles once those first comparisons did:
	 * `base` then knows the record.
	 */
	recordBase(inputs: BaseInputs): Promise<void> {
		// A record arriving after the close (a scan that ended late) watches nothing.
		if (this.#deps.closed()) return Promise.resolve();
		const record = new Map<string, string>();
		for (const [file, hash] of inputs) {
			const path = real(file);
			if (!ignored(path)) record.set(path, hash);
		}
		for (const path of record.keys()) this.#locate(dirname(path));
		this.#records.push(record);
		for (const path of record.keys()) this.#recorded.add(path);
		// Its files' unread ones are reported together, as a sweep's are.
		return this.#compareAll([...record.keys()], this.#deps.closingContext).then(({ paths, error }) =>
			this.#deps.reportUnread(paths, error),
		);
	}

	/** The base files `base` names now, in order: the kept list (`#base`), built after a comparison changed it. */
	changedFiles(): string[] {
		this.#base ??= [...new Set([...this.#differing, ...this.#added])].sort();
		return this.#base;
	}

	/**
	 * The comparisons under way ended (or the watcher closed). Its wait on the close goes when the comparisons end:
	 * nothing stays registered per answer.
	 */
	async settled(): Promise<void> {
		if (this.#comparing.size > 0) {
			await awaitWithContext(Promise.all(this.#comparing.values()), this.#deps.closingContext).catch(() => {});
		}
	}

	/** How many files the records name (a sweep reads each). */
	get recordedCount(): number {
		return this.#recorded.size;
	}

	/** Every base file known: the recorded, added and unverified ones, deduplicated. */
	knownFiles(): string[] {
		return [...new Set([...this.#recorded, ...this.#unverified, ...this.#added])];
	}

	/**
	 * Whether a sweep reads the file at `path` through its base comparison: a recorded, added or unverified base file, or
	 * a source file in a base directory.
	 */
	comparedHere(path: string): boolean {
		return (
			this.#recorded.has(path) ||
			this.#added.has(path) ||
			this.#unverified.has(path) ||
			(this.inBaseDir(path) && SOURCE_EXTENSIONS.has(extname(path)))
		);
	}

	/** Whether a change at `path` concerns base code: a recorded file, or anything in a base directory. */
	isBase(path: string): boolean {
		if (this.#recorded.has(path) || this.inBaseDir(path)) return true;
		for (const file of this.#recorded) if (inside(path, file)) return true;
		return false;
	}

	/** Whether `path` is a base directory or in one. */
	inBaseDir(path: string): boolean {
		return this.#deps.baseDirs.some((dir) => dir === path || inside(dir, path));
	}

	/** Compares the base files at or under `path` again (`#baseFilesAt`); an event's unread paths reported together. */
	compareAt(path: string): void {
		void this.#compareAll([...this.#baseFilesAt(path)], this.#deps.closingContext).then(({ paths: unread, error }) =>
			this.#deps.reportUnread(unread, error),
		);
	}

	/**
	 * Compares the base file at `path` once its comparisons under way are done (reads of one path run in order), within
	 * `context`; what the read gave (`undefined`: the context ended first, nothing changed).
	 */
	compare(path: string, context: Context): Promise<ContentRead | undefined> {
		const next = (this.#comparing.get(path) ?? Promise.resolve()).then(() => this.#compareNow(path, context));
		this.#comparing.set(path, next);
		void next.then(() => {
			if (this.#comparing.get(path) === next) this.#comparing.delete(path);
		});
		return next;
	}

	/**
	 * Reads the file at `path`: it differs while any record has other bytes for it (or it is gone); it is new while it is
	 * a source file in a base directory the start's inventory lacks, whatever other records name it (a page's base
	 * reading it does not make it the server's).
	 */
	async #compareNow(path: string, context: Context): Promise<ContentRead | undefined> {
		const content = await this.#deps.reads.read(path, context);
		// Ended with its context: nothing changes.
		if (content === undefined || this.#deps.closed()) return content;
		// No descriptor to read it with: its marks stay as they are, read again by every sweep (the caller reports it).
		if (content.kind === "unknown") {
			this.#unverified.add(path);
			return content;
		}
		this.#unverified.delete(path);
		const hash = content.kind === "bytes" ? content.hash : content.kind === "gone" ? undefined : NOT_A_FILE;
		const differs = this.#records.some((record) => {
			const recorded = record.get(path);
			return recorded !== undefined && recorded !== hash;
		});
		const added =
			hash !== undefined && !this.#own.has(path) && this.inBaseDir(path) && SOURCE_EXTENSIONS.has(extname(path));
		// The list changes only when the file enters or leaves it: one in both sets that leaves one of them stays named,
		// and its marks keep their `base` array, unpublished.
		const named = this.#differing.has(path) || this.#added.has(path);
		toggle(this.#differing, path, differs);
		toggle(this.#added, path, added);
		if (named !== (differs || added)) {
			this.#base = undefined;
			this.#deps.changed();
		}
		return content;
	}

	/** Compares `paths` (base files) at once, in order with other comparisons of each; the paths left unread. */
	async #compareAll(paths: readonly string[], context: Context): Promise<{ paths: string[]; error: unknown }> {
		const reads = await Promise.all(paths.map((path) => this.compare(path, context)));
		const unread: string[] = [];
		let error: unknown;
		for (const [index, read] of reads.entries()) {
			if (read?.kind !== "unknown") continue;
			unread.push(paths[index]!);
			error = read.error;
		}
		return { paths: unread, error };
	}

	/**
	 * The base files an event at `path` concerns: the recorded, added and unverified ones at or under it, and the source
	 * files now in the base directories there (a directory added, removed or moved names only itself).
	 */
	#baseFilesAt(path: string): ReadonlySet<string> {
		const paths = new Set<string>();
		if (this.#recorded.has(path) || this.#added.has(path) || this.#unverified.has(path)) paths.add(path);
		else {
			for (const file of [...this.#recorded, ...this.#added, ...this.#unverified])
				if (inside(path, file)) paths.add(file);
			for (const dir of this.#deps.baseDirs) {
				const scanned = dir === path || inside(path, dir) ? dir : inside(dir, path) ? path : undefined;
				if (scanned !== undefined) for (const file of sourceFiles(scanned)) paths.add(file);
			}
		}
		return paths;
	}

	/**
	 * Adds `dir` to where base code lives (a base directory, or one holding recorded files outside them): it and its
	 * ancestors are watched. A directory inside a base directory is its tree's.
	 */
	#locate(dir: string): void {
		if (this.#locations.has(dir) || (this.inBaseDir(dir) && !this.#deps.baseDirs.includes(dir))) return;
		this.#locations.add(dir);
		for (let each = dir; ; each = dirname(each)) {
			this.#anchored.add(each);
			if (each === dirname(each)) break;
		}
		this.#watchLocation(dir);
	}

	/**
	 * Watches location `dir`'s existing ancestors alone, then `dir` itself: as a tree for a base directory, alone for
	 * one holding recorded files. A part that does not exist is skipped: its parent's watch reports its arrival.
	 */
	#watchLocation(dir: string): void {
		const ancestors: string[] = [];
		for (let each = dirname(dir); ; each = dirname(each)) {
			ancestors.unshift(each);
			if (each === dirname(each)) break;
		}
		for (const ancestor of ancestors) this.#watchAlone(ancestor);
		if (this.#deps.baseDirs.includes(dir)) this.#deps.watchTreeDirs(dir);
		else this.#watchAlone(dir);
	}

	/**
	 * Watches directory `dir` alone (once) for base code: a recorded (or differing) file there is compared; an entry on the
	 * way to a location created, removed, moved or replaced (another identity: not an attribute change) renews the
	 * watches under it. A directory that does not exist or cannot be watched (an ancestor without access) is skipped.
	 */
	#watchAlone(dir: string): void {
		if (this.#baseWatchers.has(dir) || this.#deps.watchingFailed()) return;
		let watcher: FSWatcher;
		try {
			watcher = watch(dir, (event, file) => {
				if (file === null) return;
				const path = join(dir, file);
				if (this.#recorded.has(path)) this.#deps.mark(path);
				else if (event === "rename" && this.#anchored.has(path) && this.#replaced(path))
					this.#renamedOnTheWay(path);
			});
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM") this.#deps.failed(error);
			return;
		}
		watcher.on("error", (error) => this.#deps.failed(error));
		this.#baseWatchers.set(dir, watcher);
		this.#deps.identities.set(dir, identityAt(dir));
	}

	/** Whether the directory at `path` is not the one watched there (created, removed, or another one now). */
	#replaced(path: string): boolean {
		return identityAt(path) !== this.#deps.identities.get(path);
	}

	/**
	 * Renews the watches under `path`, renamed on the way to base code, once the events of this task are in: a burst
	 * renews each subtree once (the outermost renamed path covers those under it).
	 */
	#renamedOnTheWay(path: string): void {
		this.#renamed.add(path);
		if (this.#renewing) return;
		this.#renewing = true;
		setImmediate(() => {
			this.#renewing = false;
			const renamed = [...this.#renamed];
			this.#renamed.clear();
			if (this.#deps.closed() || this.#deps.watchingFailed()) return;
			for (const each of renamed) if (!renamed.some((other) => inside(other, each))) this.#reconcile(each);
		});
	}

	/**
	 * The directory at `path`, on the way to base code, was created, removed, moved or replaced (its watches may be dead,
	 * its inode reused: renewed whatever they are): every base watch at or under it starts again where the paths now are,
	 * and the base files there are compared.
	 */
	#reconcile(path: string): void {
		for (const [dir, watcher] of this.#baseWatchers) {
			if (dir !== path && !inside(path, dir)) continue;
			watcher.close();
			this.#baseWatchers.delete(dir);
			this.#deps.identities.delete(dir);
		}
		for (const dir of this.#deps.baseDirs) if (dir === path || inside(path, dir)) this.#deps.unwatchTreeDirs(dir);
		for (const dir of this.#locations) if (dir === path || inside(path, dir)) this.#watchLocation(dir);
		this.compareAt(path);
	}

	/** Closes every base watch (the close, or watching failed: the sweeps still see changes). */
	stopWatching(): void {
		for (const watcher of this.#baseWatchers.values()) watcher.close();
		this.#baseWatchers.clear();
	}

	/** The records and their files go with the close: a closed watcher answers what it knew. */
	close(): void {
		this.stopWatching();
		this.#recorded.clear();
		this.#unverified.clear();
		this.#records.length = 0;
	}
}

/** Puts `path` in `set` or takes it out (`present`). */
function toggle(set: Set<string>, path: string, present: boolean): void {
	if (present) set.add(path);
	else set.delete(path);
}
