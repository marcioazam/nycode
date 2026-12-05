// The sweep pipeline: every tracked file read and every tracked directory listed in one pass, what changed observed
// (directories new to the watcher listed recursively before they are tracked), then marked as its events would have —
// so an apply sees every save completed before it whether or not its event was delivered.

import { basename, dirname, join } from "node:path";
import { awaitWithContext, type Context } from "../../../context/index.ts";
import type { ContentRead, ContentReads } from "../content-reads.ts";
import { type DirectoryState, type Fingerprints, type Listed, type Look, UNLISTED } from "../fingerprints.ts";
import { inside } from "../scripts/build.ts";
import { IGNORED } from "./paths.ts";

/** What a sweep observed of its directories' changes (`observe`). */
export type Observed = {
	readonly changed: Set<string>;
	readonly stale: readonly string[];
	readonly adopt: Map<string, DirectoryState>;
	readonly files: string[];
	readonly unlisted: string[];
	/** The directories whose own listing found them gone though their parent's names them, by parent (`Omitted`). */
	readonly omitted: Map<string, Set<string>>;
	error: unknown;
};

/** What a sweep needs of the watcher it serves, each a narrow seam, none reaching into it. */
export type SweepDeps = {
	/** Every read of file contents, at most a few descriptors at once. */
	readonly reads: ContentReads;
	/** The directories of its trees, tracked (fingerprinted) whether or not watching works. */
	readonly tracked: ReadonlySet<string>;
	readonly closed: () => boolean;
	/** Whether a file is read through its base comparison instead of the sweep's own read. */
	readonly comparedHere: (path: string) => boolean;
	/** Every base file known (recorded, added, unverified): compared by every sweep. */
	readonly knownBaseFiles: () => readonly string[];
	/** Compares the base file at `path`, in order with its other comparisons. */
	readonly compare: (path: string, context: Context) => Promise<ContentRead | undefined>;
	/** Tracks what was observed, with its marks. */
	readonly track: (observed: Observed) => void;
	/** Marks what a change at `path` asks of the plugins. */
	readonly markPlugins: (path: string) => void;
	/** Reports paths left unread for want of descriptors, once per sweep. */
	readonly reportUnread: (paths: Iterable<string>, error: unknown) => void;
};

/**
 * Sweeps the base files and what `seen` tracks, one read per path (D172, D179). First every file `seen` holds is read
 * (but the base files: their comparisons read them) and every directory listed, and the directories new to the
 * watcher are listed too (`observe`); then, through their comparisons (in order with the ones events start), the
 * known base files (recorded, added, unverified), the base files plugins read, and those the listings show new or
 * changed. Then, as the events would have: what was observed is tracked (`track`), the listings' changes are marked
 * as events in their directories, a file whose bytes are not what one of its plugin readers got (a base file checked
 * with its comparison's read) as a change of it (a save of the same bytes marks nothing), and the listings are
 * committed. What a read or listing found no descriptor for changes nothing (read again next time) and the sweep
 * reports it, once. Nothing is marked or tracked once closed or aborted (a comparison a finished read settled stands).
 */
export async function sweepPaths(deps: SweepDeps, seen: readonly Fingerprints[], context: Context): Promise<void> {
	// A base file is read by its comparison alone, also when a plugin reads it: the recorded, added and unverified
	// ones, and a source file in a base directory (new there, or a plugin's added since the start).
	const looks = await Promise.all(
		seen.map((each) => each.look(deps.reads, (path) => deps.comparedHere(path), context)),
	);
	const observed = await observe(deps, looks, context);
	// Every base file known (an addition rechecked too: removed again, it is no longer new), every plugin file left to
	// its comparison, and the source files the listings show new in a base directory.
	const compares = new Set(deps.knownBaseFiles());
	for (const look of looks) for (const path of look.elsewhere.keys()) compares.add(path);
	for (const file of observed.files) if (deps.comparedHere(file)) compares.add(file);
	const base = [...compares];
	const compared = await awaitWithContext(Promise.all(base.map((path) => deps.compare(path, context))), context);
	context.abortSignal?.throwIfAborted();
	if (deps.closed()) return;
	const unknown = new Set([...looks.flatMap(({ unlisted }) => unlisted), ...observed.unlisted]);
	let failure = looks.find(({ unlisted }) => unlisted.length > 0)?.error ?? observed.error;
	const marked: string[] = [];
	const check = (path: string, read: ContentRead | undefined, hashes: readonly (string | undefined)[]) => {
		if (read?.kind === "unknown") {
			unknown.add(path);
			failure = read.error;
		} else if (read !== undefined && hashes.length > 0 && differs(read, hashes)) marked.push(path);
	};
	for (const look of looks) for (const { path, hashes, read } of look.files) check(path, read, hashes);
	for (const [index, path] of base.entries()) {
		const hashes = looks.flatMap(({ elsewhere }) => elsewhere.get(path) ?? []);
		check(path, compared[index], hashes);
	}
	deps.track(observed);
	for (const path of observed.changed) deps.markPlugins(path);
	for (const path of marked) if (!observed.changed.has(path)) deps.markPlugins(path);
	for (const look of looks) look.commit(observed.omitted);
	deps.reportUnread(unknown, failure);
}

/**
 * What the looks' directory changes mean, observed without changing anything: the paths changed (as their events
 * would name them), the directories gone or replaced (`stale`: what was tracked beneath them goes), the directories
 * new to the watcher with what was seen of them (`adopt`: listed now through the limiter, recursively, so the listing
 * that names their files is the one they are tracked with), and the files those listings show new. A directory it
 * could not list for want of descriptors is adopted unlisted (listed again by the next sweep) and reported; one its
 * parent's listing names but its own listing finds gone (tracked or new) is `omitted`: left out of its parent's
 * listing, so one made there later is new.
 */
async function observe(deps: SweepDeps, looks: readonly Look[], context: Context): Promise<Observed> {
	const changes = looks.flatMap(({ directories }) => directories);
	const stale = changes.flatMap((change) =>
		change.kind === "went" || (change.kind === "new" && change.replaced) ? [change.path] : [],
	);
	const beneathStale = (path: string) => stale.some((dir) => inside(dir, path));
	const observed: Observed = {
		changed: new Set(),
		stale,
		adopt: new Map(),
		files: [],
		unlisted: [],
		omitted: new Map(),
		error: undefined,
	};
	// Two observations disagree: the parent's listing names the directory, its own finds it gone.
	const omit = (dir: string) => {
		const names = observed.omitted.get(dirname(dir));
		if (names === undefined) observed.omitted.set(dirname(dir), new Set([basename(dir)]));
		else names.add(basename(dir));
	};
	// Each directory to list once, however many changes name it.
	let next = new Set<string>();
	// The entries `names` of directory `dir` as `listing` shows them, new to the watcher: files to compare, and
	// directories not tracked (or tracked beneath a stale one) to list.
	const take = (dir: string, listing: Listed, names: Iterable<string>) => {
		for (const name of names) {
			const path = join(dir, name);
			if (IGNORED.has(name) || !listing.entries.has(name)) continue;
			if (!listing.directories.has(name)) observed.files.push(path);
			else if (!deps.tracked.has(path) || beneathStale(path)) next.add(path);
		}
	};
	for (const change of changes) {
		// Beneath a directory gone or replaced, the old tracking's changes say nothing: its new contents are listed anew.
		if (beneathStale(change.path)) continue;
		observed.changed.add(change.path);
		if (change.kind === "went") {
			observed.files.push(change.path);
			omit(change.path);
		} else if (change.kind === "entries") {
			for (const name of change.names) observed.changed.add(join(change.path, name));
			take(change.path, change.listing, change.names);
		} else {
			if (change.replaced || !deps.tracked.has(change.path)) observed.adopt.set(change.path, change.listing);
			take(change.path, change.listing, change.listing.entries.keys());
		}
	}
	while (next.size > 0) {
		const dirs = [...next];
		next = new Set();
		const listings = await awaitWithContext(Promise.all(dirs.map((dir) => deps.reads.list(dir, context))), context);
		context.abortSignal?.throwIfAborted();
		for (const [index, dir] of dirs.entries()) {
			// Defined: a listing answers nothing only once the context ended, which rejected above.
			const listing = listings[index]!;
			if (listing.kind === "gone") {
				omit(dir);
				continue;
			}
			if (listing.kind === "unknown") {
				observed.adopt.set(dir, UNLISTED);
				observed.unlisted.push(dir);
				observed.error = listing.error;
				continue;
			}
			observed.adopt.set(dir, listing);
			take(dir, listing, listing.entries.keys());
		}
	}
	return observed;
}

/** Whether `content` is not the bytes one of `hashes` stands for (a reader with no hash known always differs). */
function differs(content: ContentRead, hashes: readonly (string | undefined)[]): boolean {
	return content.kind !== "bytes" || hashes.some((hash) => hash !== content.hash);
}
