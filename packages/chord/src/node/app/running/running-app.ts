// The running app (`startServer`'s `App`): the owner link, the bases' builds and the base
// code recording after the start, `applyChanges`, the export, import and delete of an address's data under its worker's
// lock, and the close in order.

import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { awaitWithContext, type Context, withAbortSignal } from "../../../context/index.ts";
import type { Address, HostKind } from "../../../contracts/index.ts";
import { isChordError, type Principal } from "../../../data/index.ts";
import type { Host } from "../../../host/index.ts";
import { decodeJsonl, encodeJsonl, type Store } from "../../../store/index.ts";
import type { HttpComponent, ListenAddress } from "../../http/index.ts";
import type { AppliedChanges, Plugins } from "../../plugins/index.ts";
import type { TuiSurface, WebSurface } from "../../surfaces/index.ts";
import { type ProcessLock, processLock, type Workers } from "../../workers/index.ts";
import type { App, AppOptions, AppPlugins, DataImportOptions } from "../app.ts";
import { ARCHIVE_FORMAT, type ArchiveManifest, exists, packData, unpackStaging } from "../archive/archive.ts";
import { addressParam, HostData } from "../archive/data.ts";
import { OWNER_PATH } from "../auth/owner.ts";
import { workerDirectory } from "../layout.ts";

/** A client surface of the app: its name (`web`, `tui`), its entry, the surface. */
export type Surface<P extends Principal> = {
	readonly name: "web" | "tui";
	readonly entry: string;
	readonly surface: WebSurface<P> | TuiSurface<P>;
};

/**
 * Whether a host data commit's rejection leaves its outcome unknown: the store stopped after or during `COMMIT`
 * (`unavailable/storage_failed`), so the commit may stand.
 */
function unknownOutcome(error: unknown): boolean {
	return isChordError(error) && error.code === "unavailable" && error.reason === "storage_failed";
}

/** The process lock of the worker at `address`: its worker holds it while it runs, an export or import meanwhile. */
export function workerLock(name: string, dataDir: string, key: string): string {
	return `${name}:${dataDir}:${key}`;
}

/** How long an export or import waits for a worker's lock: past it a worker holds it (it runs or starts). */
const ADDRESS_LOCK_MS = 2000;

/** The host of the owner link for the address listened on: loopback for a wildcard, an IPv6 address in brackets. */
function linkHost(host: string): string {
	if (host === "0.0.0.0" || host === "") return "127.0.0.1";
	if (host === "::") return "[::1]";
	return host.includes(":") ? `[${host}]` : host;
}

export class RunningApp<P extends Principal> implements App<P> {
	readonly host: Host<P>;
	readonly http: HttpComponent<P>;
	readonly workers: ReadonlyMap<string, Workers<HostKind>>;
	readonly plugins: AppPlugins;
	readonly dataDir: string;
	readonly ownerTokenFile: string;
	readonly #component: Plugins;
	/** The client surfaces, filled before the server's load. */
	readonly #surfaces: readonly Surface<P>[];
	readonly #store: Store;
	readonly #lock: ProcessLock;
	/** Ends the kit's own work after the start (the surfaces' builds, the scan of the server's code). */
	readonly #own: { readonly context: Context; readonly cancel: (reason?: unknown) => void };
	readonly #options: AppOptions<P>;
	#link = "";
	/** The bases' builds after the start (`buildBases`). */
	#building: Promise<void> = Promise.resolve();
	/** The recording of the base code after the start (`watchBaseCode`). */
	#scanning: Promise<void> = Promise.resolve();
	/** The base code is recorded (`#scanning` settled): an apply waits for nothing more. */
	#scanned = false;
	#closing: Promise<void> | undefined;

	constructor(
		host: Host<P>,
		http: HttpComponent<P>,
		workers: ReadonlyMap<string, Workers<HostKind>>,
		plugins: Plugins,
		surfaces: readonly Surface<P>[],
		server: {
			readonly store: Store;
			readonly lock: ProcessLock;
			readonly own: { readonly context: Context; readonly cancel: (reason?: unknown) => void };
		},
		layout: { readonly dataDir: string; readonly plugins: string; readonly ownerToken: string },
		options: AppOptions<P>,
	) {
		this.host = host;
		this.http = http;
		this.workers = workers;
		this.#component = plugins;
		this.#surfaces = surfaces;
		this.#store = server.store;
		this.#lock = server.lock;
		this.#own = server.own;
		this.#options = options;
		this.dataDir = layout.dataDir;
		this.ownerTokenFile = layout.ownerToken;
		this.plugins = {
			state: plugins.state,
			install: (source, context) => plugins.installPlugin(source, layout.plugins, context),
			component: plugins,
		};
	}

	/**
	 * The start finished: the owner link's token and the address it names (the one listened on), the bases' builds and
	 * the recording of the base code under way (`basesBuilt`, `baseWatched`).
	 */
	started(token: string, listening: ListenAddress, building: Promise<void>, scanning: Promise<void>): void {
		this.#link = `http://${linkHost(listening.host)}:${listening.port}${OWNER_PATH}#${token}`;
		this.#building = building;
		this.#scanning = scanning;
		void scanning.then(() => {
			this.#scanned = true;
		});
	}

	ownerLink(): string {
		return this.#link;
	}

	get basesBuilt(): Promise<void> {
		return this.#building;
	}

	get baseWatched(): Promise<void> {
		return this.#scanning;
	}

	get web(): { readonly base: string | undefined } | undefined {
		return this.#surfaceBase("web");
	}

	get tui(): { readonly base: string | undefined } | undefined {
		return this.#surfaceBase("tui");
	}

	/** The surface `name`'s base hash once built, when the app has that surface. */
	#surfaceBase(name: "web" | "tui"): { readonly base: string | undefined } | undefined {
		const found = this.#surfaces.find((each) => each.name === name);
		if (found === undefined) return undefined;
		const { built } = found.surface;
		return { base: built?.kind === "built" ? built.base : undefined };
	}

	async applyChanges(context: Context): Promise<AppliedChanges> {
		// The answer covers the base code the start records (its bases' records and the scan): an apply during that
		// recording waits for it, bounded by the caller and the close; the start itself waits for nothing. Once recorded,
		// nothing is waited for (no signal joined per apply). `withCancel` gives its context a signal.
		if (!this.#scanned)
			await awaitWithContext(this.#scanning, withAbortSignal(this.#own.context.abortSignal!, context));
		// One build and rollout at a time (`Plugins.apply`): the server, every worker kind, then the clients.
		const steps = [
			this.#component.step("server", this.host),
			...[...this.workers].map(([name, each]) => each.step(name)),
			...this.#surfaces.map(({ name, surface }) => surface.step(name)),
		];
		return this.#component.apply(steps, context);
	}

	async exportData(address: Address, path: string, context: Context): Promise<void> {
		const workers = this.#workersOf(address);
		const manifest = this.#manifest(address);
		const target = resolve(path);
		// The server's part first, staged beside the archive: the worker or `packData` packs it with the rest.
		const staging = await mkdtemp(join(dirname(target), ".chord-server-"));
		const server = join(staging, "server.archive");
		try {
			const parts = encodeJsonl(this.host.exportHostData(address, context));
			await pipeline(parts, createWriteStream(server, { mode: 0o600 }));
			await this.#exportWorker(workers, address, manifest, server, target, context);
		} finally {
			await rm(staging, { recursive: true, force: true });
		}
	}

	/** Packs the worker's data with the server's part `server` at `target`, by the running worker or under its lock. */
	async #exportWorker(
		workers: Workers<HostKind>,
		address: Address,
		manifest: ArchiveManifest,
		server: string,
		target: string,
		context: Context,
	): Promise<void> {
		// Running: the worker packs its own store. Else the lock, unless a worker starts first: then ask it.
		for (let attempt = 1; ; attempt++) {
			if (workers.state.value[address.key]?.status === "running") {
				const data = await this.host.get(HostData, { address: addressParam(address) }, context);
				try {
					await data.exportTo({ path: target, manifest: JSON.stringify(manifest), server }, context);
				} finally {
					data.release();
				}
				return;
			}
			const lock = await this.#workerLock(address, context);
			if (lock !== undefined) {
				try {
					await packData(workerDirectory(this.dataDir, address), manifest, server, target, context);
				} finally {
					await lock.release();
				}
				return;
			}
			if (attempt === 5) throw new Error(`exportData: the worker at ${address.key} keeps starting; try again`);
		}
	}

	async importData(
		archive: string,
		address: Address,
		context: Context,
		options: DataImportOptions = {},
	): Promise<void> {
		this.#workersOf(address);
		const { name, limits = {} } = this.#options;
		const existing = options.existing ?? "refuse";
		const accept = (manifest: ArchiveManifest): void => {
			// A trust boundary: an archive from anywhere.
			if (manifest?.format !== ARCHIVE_FORMAT) throw new Error(`importData: not a format ${ARCHIVE_FORMAT} archive`);
			if (manifest.app !== name) throw new Error(`importData: an archive of "${manifest.app}", not "${name}"`);
			if (manifest.address?.kind !== address.kind) {
				throw new Error(`importData: an archive of a ${String(manifest.address?.kind)}, not a ${address.kind}`);
			}
		};
		const dir = workerDirectory(this.dataDir, address);
		await this.#underLock(address, "importData", "has data (its worker runs)", context, async () => {
			if (existing === "refuse" && (await exists(dir))) {
				throw new Error(`importData: ${dir} exists already (an address is imported once)`);
			}
			// (1) Unpacked whole into staging: nothing changed yet.
			const bounds = { bytes: limits.importBytes, entries: limits.importEntries };
			const { staging } = await unpackStaging(resolve(archive), dirname(dir), accept, bounds, context);
			const aside = existing === "replace" && (await exists(dir)) ? `${dir}.aside-${randomUUID()}` : undefined;
			let placed = false;
			const undo = async (): Promise<void> => {
				await rm(placed ? dir : staging, { recursive: true, force: true });
				if (aside !== undefined && (await exists(aside))) await rename(aside, dir);
			};
			try {
				// (2) The old directory aside, (3) the new one in place.
				if (aside !== undefined) await rename(dir, aside);
				await rename(staging, dir);
				placed = true;
				// (4) The server's part, the one commit, last.
				const parts = decodeJsonl(createReadStream(join(dir, "server.archive")));
				await this.host.importHostData(parts, context, { address, existing });
			} catch (error) {
				if (unknownOutcome(error)) {
					// It may have committed: undoing could pair the old directory with the new server data.
					throw new Error(
						`importData: ${address.key}: the server's commit has an unknown outcome; nothing was undone (the ` +
							`new directory is in place${aside === undefined ? "" : `, the old one at ${aside}`}). Run the ` +
							`import again with existing: "replace" once the server's store is back.`,
						{ cause: error },
					);
				}
				await undo();
				throw error;
			}
			// Committed: what is left over is harmless, so these never fail the import.
			await rm(join(dir, "server.archive"), { force: true }).catch(() => {});
			if (aside !== undefined) await rm(aside, { recursive: true, force: true }).catch(() => {});
		});
	}

	async deleteData(address: Address, context: Context): Promise<void> {
		this.#workersOf(address);
		const dir = workerDirectory(this.dataDir, address);
		await this.#underLock(address, "deleteData", "runs; stop its worker first", context, async () => {
			// The server's part first (the one commit); a crash before the directory goes leaves it orphaned (nothing
			// refers to it) and a repeated `deleteData` removes it.
			await this.host.deleteHostData(address, context);
			await rm(dir, { recursive: true, force: true });
		});
	}

	/** Runs `work` under the worker's lock of `address` (refused while its worker runs: `<what>: <key> <held>`). */
	async #underLock(
		address: Address,
		what: string,
		held: string,
		context: Context,
		work: () => Promise<void>,
	): Promise<void> {
		const lock = await this.#workerLock(address, context);
		if (lock === undefined) throw new Error(`${what}: ${address.key} ${held}`);
		try {
			await work();
		} finally {
			await lock.release();
		}
	}

	/** The process lock of the worker at `address` (the one its worker takes at start), or `undefined` while held. */
	async #workerLock(address: Address, context: Context): Promise<ProcessLock | undefined> {
		const waited = AbortSignal.timeout(ADDRESS_LOCK_MS);
		try {
			return await processLock(
				workerLock(this.#options.name, this.dataDir, address.key),
				withAbortSignal(waited, context),
			);
		} catch (error) {
			if (waited.aborted) return undefined;
			throw error;
		}
	}

	close(context: Context): Promise<void> {
		this.#closing ??= this.#close(context);
		return this.#closing;
	}

	/** The workers of `address`'s kind. */
	#workersOf(address: Address): Workers<HostKind> {
		const workers = this.workers.get(address.kind);
		if (workers === undefined) throw new Error(`app: no worker kind "${address.kind}"`);
		return workers;
	}

	/** The manifest of `address`'s archive. */
	#manifest(address: Address): ArchiveManifest {
		const { name, api } = this.#options;
		return {
			format: ARCHIVE_FORMAT,
			app: name,
			api: api.versions[0] ?? "",
			address: { kind: address.kind, key: address.key },
		};
	}

	/** Whether the app is closing or closed: what runs after the start stops there. */
	closing(): boolean {
		return this.#closing !== undefined;
	}

	/**
	 * The close, in order: the kit's own work (the context the surfaces were made with and the scan runs in: a surface's
	 * build or the scan under way ends, its child killed, before HTTP drains the requests waiting for it, which answer
	 * 503), HTTP (it drains requests the host's close would seal), workers, host, store, the plugins' watcher, then the
	 * data directory's lock. What the recording of the base code finishes after the close is dropped.
	 */
	async #close(context: Context): Promise<void> {
		this.#own.cancel(new Error("app: closed"));
		await this.http.close(context);
		for (const workers of this.workers.values()) await workers.close(context);
		await this.host.close(context);
		await this.#store.close(context);
		this.#component.close();
		await this.#lock.release();
	}
}
