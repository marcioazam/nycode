// `startServer` (slice 13 §1, §5; decisions "The app kit, point 1" to "point 5"): the server of an app built with the kit.
// It lays out the data directory, opens the server's store, creates the server host, the HTTP component and one
// workers component per worker kind, the plugins component over the app's required root and the user's root, loads
// the server's plugins with the kit's own facets (the start-data object, sign-ins, the owner link, pairing, files),
// and gives the app the controls it needs: the owner link, `applyChanges`, installs, export, import and delete per
// address (the worker's data and the server's records and rows belonging to the address).
// After the listen, off the start's path, it builds the bases (the surfaces' base bundles, each worker kind's worker
// base) and records the base code the `base` mark compares: a change of any of it asks for a restart, the marks'
// `base` and `applyChanges` name the files (decision "A base change answers restart needed").

import { join, resolve, sep } from "node:path";
import type { TelemetryContext } from "@nycode/telemetry";
import { type Context, withAbortSignal, withCancel, withoutAbortSignal } from "../../context/index.ts";
import { type Address, type HostKind, hostKind, type KindShape } from "../../contracts/index.ts";
import type { Principal } from "../../data/index.ts";
import { principalKey, samePrincipal } from "../../data/principal.ts";
import { createHost, type Host, type HostError, type PluginFacet, type PrincipalAttributes } from "../../host/index.ts";
import { isJsonValue, type JsonValue } from "../../json.ts";
import { openNodeSqliteDatabase } from "../../sqlite/node.ts";
import { openStore, type Store, sqliteBackend } from "../../store/index.ts";
import { localeChoiceFacet, themeChoiceFacet, themesFacet, translationsFacet } from "../../surfaces/index.ts";
import { type TelemetryIngestTarget, telemetryIngestFacet } from "../../telemetry-ingest/index.ts";
import type { Watchable } from "../../watch.ts";
import { createHttp, type HttpComponent, type HttpError, type ListenAddress } from "../http/index.ts";
import {
	type AppliedChanges,
	createPlugins,
	type HostPackages,
	type InstallOptions,
	type PluginRoot,
	type PluginSource,
	type Plugins,
	type PluginsError,
	type PluginsState,
} from "../plugins/index.ts";
import {
	editedSince,
	nodeBaseInputs,
	processConditions,
	type SurfaceBuilt,
	type TuiSurfaceOptions,
	tuiSurface,
	WEB_PREFIX,
	type WebRoutesOptions,
	type WebSurfaceOptions,
	webSurface,
} from "../surfaces/index.ts";
import {
	createWorkers,
	type ProcessLock,
	processLock,
	type Workers,
	type WorkersBuilt,
	type WorkersError,
} from "../workers/index.ts";
import { OwnerLink, ownerFacet, ownerTokenFile } from "./auth/owner.ts";
import { Pairings, pairingFacet } from "./auth/pairing.ts";
import { secretFile } from "./auth/secrets.ts";
import { createSignIns } from "./auth/sign-ins.ts";
import { type FilesCaps, filesFacet } from "./files/files.ts";
import { appInfoFacet } from "./info.ts";
import {
	type AppLayout,
	createLayout,
	defaultDataDir,
	openDataDir,
	privateStore,
	workerBaseDirectory,
	workerDirectory,
} from "./layout.ts";
import { RunningApp, type Surface, workerLock } from "./running/running-app.ts";

/** The server's host kind: the kit's server host is `Server()`. */
export const Server = hostKind("server");

/**
 * The app's API (slice 12): its package name, the versions it provides (newest first) and this process's modules of
 * them by specifier (`@acme/app/v3`, `@acme/app/v3/server`).
 */
export type AppApi = {
	readonly name: string;
	readonly versions: readonly string[];
	readonly modules: HostPackages;
};

/**
 * A facet kind of the app: where its builds run, and the packages besides the API its plugins share (`react`). Its API
 * modules are named by convention: `<api>/<version>` and `<api>/<version>/<kind>` for every version.
 */
export type AppKind = { readonly platform: "node" | "browser"; readonly packages?: HostPackages };

/** A worker kind: a host kind of the app and how its workers start (the workers component's options). */
export type AppWorkerKind<P extends Principal> = {
	/** The host kind (`hostKind("project", { id: str() })`). */
	readonly kind: KindShape;
	/**
	 * The worker's entry module (it calls `startWorker`), bundled with the base code it imports at start (every worker of
	 * the kind runs that snapshot until the server restarts); its Node flags and environment.
	 */
	readonly entry: string;
	readonly execArgv?: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
	/** The facet kind its workers load: `worker` by default. */
	readonly facet?: string;
	/** The app's start data for the worker at `address` (JSON), before each start. */
	readonly start: (address: Address, context: Context) => Promise<JsonValue> | JsonValue;
	/** Whether `principal` may reach the worker at `address` (synchronous). */
	readonly authorize: (principal: P, address: Address) => boolean;
	/** How long a worker idles before it stops: 5 minutes by default. */
	readonly idleMs?: () => number;
};

/**
 * What the kit reports: from its host, its HTTP component, its workers or its plugins, a base that did not build after
 * the start (`base_build`: `base` is `web`, `tui` or the worker kind's name; the server runs on, the page answers 503,
 * the kind's workers fail their start), or a failed scan of the server's own code (`server_scan`: the server runs on,
 * that code is not compared).
 */
export type AppError =
	| { readonly kind: "host"; readonly error: HostError }
	| { readonly kind: "http"; readonly error: HttpError }
	| { readonly kind: "workers"; readonly error: WorkersError }
	| { readonly kind: "plugins"; readonly error: PluginsError }
	| { readonly kind: "base_build"; readonly base: string; readonly error: unknown }
	| { readonly kind: "server_scan"; readonly error: unknown };

/**
 * What `startServer` takes. Worker kinds need `principal.worker`: a type error without it, also for a `workers` list
 * typed as an array (not a tuple) that is empty.
 */
export type AppOptions<P extends Principal> = {
	/** The app's name: its default data directory is `~/.<name>`, its archives carry it. */
	readonly name: string;
	/** The data directory (the start script's to decide; no environment variables): `~/.<name>` by default. */
	readonly dataDir?: string;
	/**
	 * The app's built-in plugins root (required): `plugins/` of the working directory by default; `{ path, installed:
	 * true }` when the app ships it (listed once, never watched or read at an apply: changed only by an upgrade, which
	 * restarts; D26, D210).
	 */
	readonly root?: string | { readonly path: string; readonly installed?: boolean };
	/** Where the server listens: `127.0.0.1`, a free port by default. */
	readonly listen?: ListenAddress;
	readonly api: AppApi;
	/** The app's facet kinds: `server` and each worker kind's facet kind among them. */
	readonly kinds: Readonly<Record<string, AppKind>>;
	/**
	 * The server's principal, each worker's (stamped on its link; only with worker kinds) and the owner's: whom the owner
	 * link, the owner token file and device pairing sign in, and who approves pairings and makes invites (`AppInfo.owner`).
	 * The owner must be strict JSON and not the server's principal (refused at start).
	 */
	readonly principal: { readonly server: P; readonly worker?: (address: Address) => P; readonly owner: P };
	/** The worker kinds; none: a server with clients only. */
	readonly workers?: readonly AppWorkerKind<P>[];
	/** The caps of each host's files (the server's and every worker's). */
	readonly files?: FilesCaps;
	/** The bounds of what public endpoints and imports may cost. */
	readonly limits?: AppLimits;
	/** How installs run npm (slice 12's `InstallOptions`): `npm` on the `PATH` by default. */
	readonly install?: InstallOptions;
	/**
	 * The web surface (slice 11): the app's web entry (the base bundle's), its page template, the paths serving the
	 * page (`["/"]`), whether the page is public, the conditions its packages resolve with (the server process's by
	 * default); the `web` facet kind. None: no web surface.
	 */
	readonly web?: AppWeb;
	/**
	 * The terminal surface (slice 11): the app's terminal entry and the conditions its packages resolve with (the server
	 * process's by default); the `tui` facet kind. None: no terminal clients.
	 */
	readonly tui?: Pick<TuiSurfaceOptions, "entry" | "conditions">;
	/**
	 * The app's telemetry store (§29; decision "The server is the one place telemetry is stored"): the server's host,
	 * its HTTP requests and the kit's ingest record to it (`createSqliteTelemetry`'s store). With one, every worker
	 * records in memory and sends its spans and metrics to the server's `WorkerTelemetry`, and pages that record
	 * (`startPage({ telemetry: true })`) theirs to `PageTelemetry`; carriers join them into one trace. None: NOOP.
	 */
	readonly telemetry?: TelemetryContext & TelemetryIngestTarget;
	/**
	 * Who a span was for (`createHost`'s `principalAttributes`): the server's hook, also stamped on the spans pages
	 * send (the principal of their link). Each worker's is its `startWorker`'s.
	 */
	readonly principalAttributes?: PrincipalAttributes<P>;
	/**
	 * The app's base code beside what the kit knows (files or directories: its API modules, its start script), hashed at
	 * start: `plugins.state.base` (restart needed) names each file that differs from what the server or a base bundle
	 * read (and each source file new in one of the directories). The kit adds every file its base bundles were built from,
	 * with the bytes they read: the web's, the terminal's and each worker kind's; a base that did not build counts as
	 * changed until a restart. `applyChanges` names the files.
	 */
	readonly base?: readonly string[];
	/**
	 * The `closeTimeout`, `readyTimeout` and `reloadDrainTimeout` of every host (the server's and each worker's): 30 s,
	 * 60 s and 5 s by default.
	 */
	readonly timeouts?: AppTimeouts;
	readonly onError: (error: AppError) => void;
} & ({ readonly workers?: readonly [] } | { readonly principal: { readonly worker: (address: Address) => P } });

/**
 * The bounds of what public endpoints, clients and imports may cost: live ephemeral sign-ins (1,000; past it the
 * oldest ends, signed out), pairings under way that anonymous clients started (100 in all, 10 per client address; past
 * them 429; the owner's own are not counted), uploads under way per `Files` object (64; past it `unavailable`, `busy`),
 * an archive's unpacked bytes (4 GiB) and entries (100,000).
 */
export type AppLimits = {
	readonly uploads?: number;
	readonly ephemeralSignIns?: number;
	readonly pendingPairings?: number;
	readonly pairingsPerAddress?: number;
	readonly importBytes?: number;
	readonly importEntries?: number;
};

/**
 * The hosts' timeouts in milliseconds (`HostOptions.closeTimeout`, `HostOptions.readyTimeout`,
 * `HostOptions.reloadDrainTimeout`).
 */
export type AppTimeouts = {
	readonly closeTimeout?: number;
	readonly readyTimeout?: number;
	readonly reloadDrainTimeout?: number;
};

/** The kit's web surface options (`webSurface`'s, its kind `web` and plugins the kit's). */
export type AppWeb = Pick<WebSurfaceOptions, "entry" | "conditions"> & Omit<WebRoutesOptions, "routes">;

/** The plugins of a running app, for its "apply changes" control and its installs. */
export type AppPlugins = {
	/** The marks (`dirty`, `install`, `set`, `base`: the changed base files): what the app's button shows. */
	readonly state: Watchable<PluginsState>;
	/** Installs plugins from git or npm into the user's root (slice 12's `installPlugin`); their names. */
	install(source: PluginSource, context: Context): Promise<readonly string[]>;
	/** The plugins component itself. */
	readonly component: Plugins;
};

/** A running app. */
export interface App<P extends Principal> {
	readonly host: Host<P>;
	readonly http: HttpComponent<P>;
	/** The workers components, by host kind name. */
	readonly workers: ReadonlyMap<string, Workers<HostKind>>;
	readonly plugins: AppPlugins;
	/**
	 * The web surface, when the app has one: its base bundle's hash once built (`basesBuilt`); `undefined` before, and
	 * when its build failed.
	 */
	readonly web: { readonly base: string | undefined } | undefined;
	/** The terminal surface, when the app has one: its base bundle's hash, as `web`'s. */
	readonly tui: { readonly base: string | undefined } | undefined;
	/** The data directory. */
	readonly dataDir: string;
	/** The owner link of this start (single use, 10 minutes): `http://127.0.0.1:<port>/_chord/owner#<token>`. */
	ownerLink(): string;
	/** The owner token file's path (a device sign-in of the owner, mode 0600). */
	readonly ownerTokenFile: string;
	/**
	 * Settles once every base (the web and terminal base bundles, each worker kind's worker base) was built after the
	 * start, or failed (reported, `base_build`). Never rejects.
	 */
	readonly basesBuilt: Promise<void>;
	/**
	 * Settles once the base code is recorded, watched and compared once, after the start: the bases' records (after
	 * `basesBuilt`) and the scan of the server's own code. Until then `plugins.state.base` is not known (empty may
	 * mean "not compared yet"); a file of the server's own code changed since the process started stays named there until
	 * a restart (Node may have loaded other bytes than the scan read).
	 */
	readonly baseWatched: Promise<void>;
	/**
	 * Builds the dirty plugins and rolls them out: the server, every worker kind, then the clients; never by itself. Calls
	 * run one after another (a later one builds after the earlier one rolled out); one whose context aborts while it
	 * waits stops waiting and builds nothing (`Plugins.apply`). Every save completed before the call counts (the apply's
	 * sweep). It answers the base files changed since the start (`restartNeeded`): a base change is applied by a restart
	 * (decision "A base change answers restart needed"). Before `baseWatched` settled it waits for it (the answer covers
	 * the base code the start records), bounded by `context` and the close; once its rollout ran it never rejects.
	 */
	applyChanges(context: Context): Promise<AppliedChanges>;
	/**
	 * Writes the data of the worker at `address` (its store and finished files, and the server's records and rows
	 * belonging to the address) as an archive at `path`, stopping nothing: a running worker packs its own store at one
	 * consistent point; without one the server packs it under the worker's lock (no worker starts meanwhile).
	 */
	exportData(address: Address, path: string, context: Context): Promise<void>;
	/**
	 * Makes the data of `address` from the archive at `archive` (an archive of an address of its kind; another address
	 * is a copy: the server's host cells and keys are rewritten), under the worker's lock; its next hold starts it. An
	 * address with data (a directory, server records or rows) is refused, unless `options.existing` is `"replace"`:
	 * then its data is replaced. A refused or definitely failed import is undone (the old directory back, nothing new
	 * left); one whose server commit has an unknown outcome (`storage_failed`) undoes nothing: the new directory stays in
	 * place and the old one aside, and the rejection says so.
	 */
	importData(archive: string, address: Address, context: Context, options?: DataImportOptions): Promise<void>;
	/**
	 * Deletes the data of `address` (its worker's directory and the server's records and rows belonging to it) under
	 * the worker's lock; refused while its worker runs.
	 */
	deleteData(address: Address, context: Context): Promise<void>;
	/** Closes the HTTP component, the workers, the host, the store, the watcher and the data directory's lock. */
	close(context: Context): Promise<void>;
}

/** What `importData` takes besides the archive and the address. */
export type DataImportOptions = {
	/** What happens when the address has data: refused (the default), or replaced. */
	readonly existing?: "refuse" | "replace";
};

/** What `startWorker` reads from its start data besides the app's: the kit's part. */
export type KitStart = {
	readonly dir: string;
	readonly facet: string;
	readonly principal: JsonValue;
	readonly server: JsonValue;
	readonly files: { readonly maxFile?: number; readonly maxTotal?: number };
	/** Whether the server has a telemetry store: the worker then sends what it records to `WorkerTelemetry`. */
	readonly telemetry: boolean;
	/** The cap of uploads under way per `Files` object (`limits.uploads`). */
	readonly uploads?: number;
	/** The app's host timeouts (`timeouts`), the worker's host takes them too. */
	readonly timeouts: AppTimeouts;
};

/**
 * Starts the app's server (§1): resolves once its plugins are loaded and it listens. A failing plugin of the app's
 * root (or a problem discovery reports there) rejects with the plugins component's `PluginError`, everything closed.
 * The bases are built right after the listen, from the files as they are then (`basesBuilt`): a page request waits
 * for its surface's, a worker start for its kind's.
 */
export async function startServer<P extends Principal>(options: AppOptions<P>, context: Context): Promise<App<P>> {
	checkOwner(options.principal.owner, options.principal.server, context);
	const { layout, cookieSecret, store, lock } = await openServer(
		resolve(options.dataDir ?? defaultDataDir(options.name)),
		context,
	);
	const { onError, api, limits = {} } = options;
	const signIns = createSignIns<P>(cookieSecret, { maxEphemeral: limits.ephemeralSignIns });
	const { telemetry, principalAttributes } = options;
	const host = createHost<P>({
		address: Server(),
		principal: options.principal.server,
		store,
		telemetry,
		...(principalAttributes === undefined ? {} : { principalAttributes }),
		...options.timeouts,
		onError: (error) => onError({ kind: "host", error }),
	});
	const http = createHttp(
		host,
		{
			listen: options.listen ?? { host: "127.0.0.1", port: 0 },
			links: { path: "/chord", opened: signIns.opened },
			telemetry,
			onError: (error) => onError({ kind: "http", error }),
		},
		context,
	);
	const plugins = createPlugins(
		{
			roots: [builtInRoot(options.root), layout.plugins],
			api: { name: api.name, versions: api.versions },
			kinds: Object.fromEntries(
				Object.entries(options.kinds).map(([name, kind]) => [
					name,
					{ platform: kind.platform, hostPackages: hostPackagesOf(api, name, kind) },
				]),
			),
			install: options.install,
			// The server's own base code, hashed now; each base bundle's record is added once built (`watchBase`).
			base: (options.base ?? []).map((path) => resolve(path)),
			publicPath: `${WEB_PREFIX}assets/`,
			onError: (error) => onError({ kind: "plugins", error }),
		},
		context,
	);
	const workers = new Map<string, Workers<HostKind>>();
	// The address key of each worker by its principal's key: the principal its link stamps on its telemetry batches.
	const workerHosts = new Map<string, string>();
	const link = new OwnerLink();
	const { owner } = options.principal;
	const core: PluginFacet<P>[] = [
		{ name: "chord.http", facet: http.facet },
		{
			name: "chord.app.info",
			facet: appInfoFacet({ dataDir: layout.dataDir, name: options.name, version: api.versions[0] ?? "", owner }),
		},
		{ name: "chord.app.sign-ins", facet: signIns.facet },
		{ name: "chord.app.owner", facet: ownerFacet(link, owner) },
		{
			name: "chord.app.pairing",
			facet: pairingFacet(
				new Pairings({ maxPending: limits.pendingPairings, perAddress: limits.pairingsPerAddress }),
				owner,
			),
		},
		{ name: "chord.app.files", facet: filesFacet(join(layout.server, "files"), options.files, limits.uploads) },
		{ name: "chord.themes", facet: themesFacet() },
		{ name: "chord.themes.choice", facet: themeChoiceFacet() },
		{ name: "chord.translations", facet: translationsFacet() },
		{ name: "chord.locale.choice", facet: localeChoiceFacet() },
	];
	if (telemetry !== undefined) {
		const facet = telemetryIngestFacet<P>({
			target: telemetry,
			// Every link of the kit's server is signed in: its pages are the app's own people's.
			admit: () => true,
			workerHost: (principal) => workerHosts.get(principalKey(principal, context)),
			principalAttributes: (principal) => host.principalAttributes(principal, context),
		});
		core.push({ name: "chord.telemetry", facet });
	}
	const surfaces: Surface<P>[] = [];
	// The kit's own work after the start (the surfaces' builds, the scan of the server's code): it ends at the close.
	const own = withCancel(withoutAbortSignal(context));
	const app = new RunningApp(host, http, workers, plugins, surfaces, { store, lock, own }, layout, options);
	// What runs after the start reports nothing once the app closes (a build or scan finishing late).
	const report = (error: AppError): void => {
		if (!app.closing()) onError(error);
	};
	try {
		for (const kind of options.workers ?? []) {
			workers.set(kind.kind.kind, workersOf(host, store, kind, options, layout, plugins, workerHosts, context));
		}
		for (const surface of surfacesOf(options, plugins, own.context)) {
			surfaces.push(surface);
			core.push({ name: `chord.${surface.name}`, facet: surface.surface.facet });
		}
		await plugins.load(host, { kind: "server", core, modules: modulesOf(api, options.kinds.server) }, context);
		await ownerTokenFile(layout.ownerToken, owner, host, context);
		const listening = await http.listening(context);
		const bases = [
			...surfaces.map(({ name, entry, surface }) => ({ name, entry, build: () => surface.build() })),
			...(options.workers ?? []).map((kind) => ({
				name: kind.kind.kind,
				entry: kind.entry,
				build: () => workers.get(kind.kind.kind)!.build(),
			})),
		];
		const compared: Promise<void>[] = [];
		const built = buildBases(bases, plugins, compared, report, () => app.closing());
		const watching = watchBaseCode(plugins, built, compared, report, () => app.closing(), own.context);
		app.started(link.renew(), listening, built, watching);
	} catch (error) {
		await app.close(context);
		throw error;
	}
	return app;
}

/**
 * Refuses an owner the kit could not recognize or that would act as the server (a declaration policy the types cannot
 * express): sign-ins keep the owner as JSON, so a field `undefined` (or anything else not strict JSON) would never
 * match it again; the server's principal reaches every worker's kit objects.
 */
function checkOwner<P extends Principal>(owner: P, server: P, context: Context): void {
	if (!isJsonValue(owner)) {
		throw new Error(
			"startServer: principal.owner must be strict JSON (no undefined fields, functions or class instances)",
		);
	}
	if (samePrincipal(owner, server, context)) {
		throw new Error("startServer: principal.owner must not be the server's principal");
	}
}

/** A base the kit builds after the listen: its name in reports, its entry, its build. */
type Base = { readonly name: string; readonly entry: string; build(): Promise<SurfaceBuilt | WorkersBuilt> };

/** What a base that did not build records for its entry: a hash no bytes have (changed until a restart). */
const NOT_BUILT = "not built at the start";

/**
 * Builds every base right after the listen, at once, from the files as they are now (owner decision "A": nothing is
 * kept between starts; the server answers meanwhile, each request needing a base waits for it). A built base's record
 * is added to what `plugins` compares (its first comparisons pushed to `compared`); a failed one is reported
 * (`base_build`) and the server runs on, its entry recorded as not built (`base` names it until a restart: fixing it
 * takes one).
 * Settles once every build ended; what ends after the close is dropped.
 */
async function buildBases(
	bases: readonly Base[],
	plugins: Plugins,
	compared: Promise<void>[],
	report: (error: AppError) => void,
	closed: () => boolean,
): Promise<void> {
	await Promise.all(
		bases.map(async ({ name, entry, build }) => {
			const built = await build();
			if (closed()) return;
			if (built.kind === "built") {
				compared.push(plugins.watchBase(built.inputs));
				return;
			}
			report({ kind: "base_build", base: name, error: built.error });
			compared.push(plugins.watchBase(new Map([[resolve(entry), NOT_BUILT]])));
		}),
	);
}

/**
 * Adds the server's own code to what `plugins` compares, once the bases are built (`built`; the scan's reads would
 * contend with the builds the first requests wait for): the static graph of its entry (the start script;
 * `nodeBaseInputs`, in the base child, killed when `context`, the kit's own, ends at the close; a file changed since
 * the process started is recorded as differing, `editedSince`). Best effort: a failed scan is reported (`server_scan`)
 * and that code not compared. An entry under `node_modules` is installed code (an npm-installed app, a test runner),
 * never compared. Settles once every record's first comparison did (the bases' in `compared` too: `base` knows them
 * all).
 */
async function watchBaseCode(
	plugins: Plugins,
	built: Promise<void>,
	compared: Promise<void>[],
	report: (error: AppError) => void,
	closed: () => boolean,
	context: Context,
): Promise<void> {
	await built;
	if (closed()) return;
	const entry = process.argv[1];
	if (entry !== undefined && !entry.split(sep).includes("node_modules")) {
		const conditions = processConditions(process.execArgv, process.env.NODE_OPTIONS);
		const scanned = await nodeBaseInputs(entry, conditions, context).then(
			(inputs) => inputs,
			(error: unknown) => {
				if (!closed()) report({ kind: "server_scan", error });
			},
		);
		if (closed()) return;
		if (scanned !== undefined) compared.push(plugins.watchBase(editedSince(scanned, performance.timeOrigin)));
	}
	await Promise.all(compared);
}

/** The app's client surfaces, in order: the web's, the terminal's (their base bundles built after the listen). */
function surfacesOf<P extends Principal>(options: AppOptions<P>, plugins: Plugins, context: Context): Surface<P>[] {
	const surfaces: Surface<P>[] = [];
	const { web, tui } = options;
	if (web !== undefined)
		surfaces.push({ name: "web", entry: web.entry, surface: webSurface({ ...web, plugins }, context) });
	if (tui !== undefined)
		surfaces.push({ name: "tui", entry: tui.entry, surface: tuiSurface({ ...tui, plugins }, context) });
	return surfaces;
}

/** How long a second server waits for the data directory's lock before it is refused. */
const SERVER_LOCK_MS = 1000;

/**
 * The server's own part of the data directory `path`: its lock (one server per data directory, by its real path: a
 * second one, also through a symbolic link, would share its stores and secrets), the layout made private, the cookie
 * secret and the server's store; the lock released when the rest fails.
 */
async function openServer(
	path: string,
	context: Context,
): Promise<{ layout: AppLayout; cookieSecret: string; store: Store; lock: ProcessLock }> {
	const dataDir = await openDataDir(path);
	const waited = AbortSignal.timeout(SERVER_LOCK_MS);
	const lock = await processLock(`chord-app:${dataDir}`, withAbortSignal(waited, context)).catch((error: unknown) => {
		throw waited.aborted ? new Error(`startServer: another server runs on ${dataDir}`) : error;
	});
	try {
		const layout = await createLayout(dataDir);
		const cookieSecret = await secretFile(layout.cookieSecret);
		await privateStore(layout.serverStore);
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(layout.serverStore)), context);
		return { layout, cookieSecret, store, lock };
	} catch (error) {
		await lock.release();
		throw error;
	}
}

/** The built-in root `root` names (`AppOptions.root`): required, absolute, `installed` as the app marks it. */
function builtInRoot(root: AppOptions<Principal>["root"]): PluginRoot {
	const { path, installed } = typeof root === "object" ? root : { path: root ?? "plugins", installed: false };
	return { path: resolve(path), required: true, installed: installed === true };
}

/** The host packages of kind `name`: the API's shared and per-kind module of every version, and its packages. */
function hostPackagesOf(api: AppApi, name: string, kind: AppKind): string[] {
	const modules = api.versions.flatMap((version) => [`${api.name}/${version}`, `${api.name}/${version}/${name}`]);
	return [...modules, ...Object.keys(kind.packages ?? {})];
}

/** This process's modules for a kind: the API's and the kind's packages. */
function modulesOf(api: AppApi, kind: AppKind | undefined): HostPackages {
	return { ...api.modules, ...kind?.packages };
}

/**
 * The workers component of one worker kind (its base built after the listen, into the kind's directory under
 * `cache/workers/`): started with the kit's part of the start data beside the app's.
 */
function workersOf<P extends Principal>(
	host: Host<P>,
	store: Store,
	kind: AppWorkerKind<P>,
	options: AppOptions<P>,
	layout: AppLayout,
	plugins: Plugins,
	workerHosts: Map<string, string>,
	context: Context,
): Workers<HostKind> {
	const { dataDir } = layout;
	const facet = kind.facet ?? "worker";
	// `AppOptions` admits worker kinds only with `principal.worker`.
	const worker = options.principal.worker as (address: Address) => P;
	const { server } = options.principal;
	return createWorkers(
		host,
		// A host kind of the app: any params; its addresses come back from its route as the kit hands them on.
		kind.kind as HostKind,
		{
			kind: facet,
			entry: kind.entry,
			...(kind.execArgv === undefined ? {} : { execArgv: kind.execArgv }),
			...(kind.env === undefined ? {} : { env: kind.env }),
			baseDir: workerBaseDirectory(layout.workerBases, kind.kind.kind),
			compileCache: layout.compileCache,
			// The server's: a worker's exit is published after the commits its calls queued there.
			store,
			// The server reaches its workers' kit objects (`HostData`) whatever the app admits.
			authorize: (principal, address) =>
				samePrincipal(principal, server, context) || kind.authorize(principal, address),
			principal: worker,
			start: async (address, ctx) => {
				const principal = worker(address);
				workerHosts.set(principalKey(principal, ctx), address.key);
				const kit: KitStart = {
					dir: workerDirectory(dataDir, address),
					facet,
					// Principals are JSON (they cross links).
					principal: principal as unknown as JsonValue,
					server: server as unknown as JsonValue,
					files: { ...options.files },
					telemetry: options.telemetry !== undefined,
					...(options.limits?.uploads === undefined ? {} : { uploads: options.limits.uploads }),
					timeouts: { ...options.timeouts },
				};
				return { kit, app: await kind.start(address, ctx) };
			},
			lock: (address) => workerLock(options.name, dataDir, address.key),
			...(kind.idleMs === undefined ? {} : { idleMs: kind.idleMs }),
			plugins,
			onError: (error) => options.onError({ kind: "workers", error }),
		},
		context,
	);
}
