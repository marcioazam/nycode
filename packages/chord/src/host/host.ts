// Hosts (§3): `createHost`, loading facets and the start barrier, links to children, the parent (connected again after
// a drop) and routes, the origins it relays holds for, getting and holding references as a principal, the heartbeat
// of every link, revocation (§4), presence (§19) and keep-alive counts, registries and root scopes (slice 8), closing;
// one batch per host. Its published plugin set, reloads and objects are `hosting/`'s.

import {
	NOOP_TELEMETRY_CONTEXT,
	type SpanAttributes,
	type TelemetryContext,
	type TelemetrySpan,
} from "@nycode/telemetry";
import { type Context, withAbortSignal, withoutAbortSignal, withTelemetry } from "../context/index.ts";
import type { Address, Contract, HostKind, ParamsOf } from "../contracts/index.ts";
import type { Params } from "../contracts/internal.ts";
import { ChordError, type FailureCause, type Principal, type PrincipalKeyFunction } from "../data/index.ts";
import { invalid, principalKey } from "../data/internal.ts";
import type { JsonValue } from "../json.ts";
import { binaryCodec, type Compression, type Link } from "../link/index.ts";
import { linkLimits } from "../link/internal.ts";
import type { Registry, RegistryValue } from "../registries/index.ts";
import type { RegistryRecord } from "../registries/internal.ts";
import {
	type HoldRequest,
	HostLink,
	type LinkRole,
	Path,
	type ProviderSide,
	type Upstream,
} from "../remote/internal.ts";
import { Batch } from "../state/internal.ts";
import type { ArchivePart } from "../store/archive/archive.ts";
import { exportHostData, type HostDataCounts, type HostImportOptions } from "../store/archive/host-data.ts";
import type { ChordStore } from "../store/store.ts";
import {
	type ChordMetrics,
	capped,
	chordMetrics,
	chordSpans,
	countingOnly,
	ended,
	hostAttribute,
	untraced,
} from "../telemetry.ts";
import type { Watchable } from "../watch.ts";
import { RevocationKeys, type RevokedBy } from "./admission/revocation.ts";
import type { Caller, Ctx } from "./call-context/ctx.ts";
import { type RootOptions, RootScopes } from "./call-context/root.ts";
import { deleteFrom, HostDataGate, type HostDataSite, importInto } from "./host-data.ts";
import type {
	GetOptions,
	Host,
	HostDeleteOptions,
	HostError,
	HostOptions,
	LinkOptions,
	LoadReport,
	PluginFailure,
	PrincipalAttributes,
	ReloadOptions,
	ReloadReport,
	Serving,
} from "./host-types.ts";
import { Placement } from "./hosting/placement.ts";
import { Publication } from "./hosting/publication.ts";
import { HostReload, loadedTwice } from "./hosting/reload.ts";
import { type RevocationSite, revokeAll } from "./hosting/revoke.ts";
import { HostEvents } from "./members/events.ts";
import type { CloseFailed } from "./object/native.ts";
import type { Holder, Removal } from "./object/object/holder.ts";
import type { ChordObject } from "./object/object.ts";
import type { Reference } from "./reference/reference/shapes.ts";
import type { CheckedParams, Target } from "./reference/reference/target.ts";
import type { Binding } from "./reference/reference.ts";
import { OldWork } from "./reload/old-work.ts";
import { ReloadCycles } from "./reload/reload-cycle.ts";
import { checkPluginNames, emptyStaged, type PluginFacet, type StagingHost } from "./reload/staging.ts";
import { Backoff } from "./routines/backoff.ts";
import { Destination, type Placed } from "./routing/destination.ts";
import { Route, type RouteHandle, type RouteOptions } from "./routing/route.ts";
import { UnboundIndex, type UnboundRequest } from "./routing/unbound.ts";
import { UnboundClock } from "./routing/unbound-clock.ts";
import { Activity, type ActivityCounts } from "./status/activity.ts";
import { type Presence, References } from "./status/presence.ts";
import { uuidv7 } from "./uuid.ts";

/**
 * A host whatever its principal type, as Chord's own parts use it: `ChordHost<P>` is invariant in `P` (`load` takes
 * facets typed for exactly `P`).
 */
export type AnyHost = Omit<ChordHost, "load" | "reload" | "accept" | "connect" | "route" | "references" | "root">;

/** Creates a host. */
export function createHost<P extends Principal = Principal, R extends JsonValue = JsonValue>(
	options: HostOptions<P, R>,
): Host<P, R> {
	return new ChordHost<P, R>(options);
}

/** The params of a type with empty params, as checked: nothing, and the empty key. */
const EMPTY_PARAMS: CheckedParams = { params: {}, key: "" };

/** What a span records for no principal. */
const NO_ATTRIBUTES: Readonly<SpanAttributes> = Object.freeze({});

/** The host: its batch, links and routes, and the parts that serve its types and hold its objects. */
export class ChordHost<P extends Principal = Principal, R extends JsonValue = JsonValue> implements Host<P, R> {
	readonly batch: Batch;
	readonly timeouts: { readonly close: number; readonly ready: number; readonly reload: number };
	/** The call window it announces on links it was not given as trusted (`HostOptions.callWindow`). */
	readonly callWindow: number;
	/** Its own `event` messages unacknowledged per link and origin at most (`HostOptions.eventWindow`). */
	readonly eventWindow: number;
	/** Its events: the emit counter, the list waiting for the event flush, the flush. */
	readonly events: HostEvents;
	/** Its old work during reloads (whether a context runs under it): see `old-work.ts`. */
	readonly oldWork = new OldWork();
	/** The waits of old work on objects that are not live, cut at once when they cycle through their own drain. */
	readonly reloadCycles = new ReloadCycles();
	readonly backoff = new Backoff((identity) => this.#placement.due(identity));
	readonly address: Address | undefined;
	readonly principal: P | undefined;
	/** This run of the host, sent in every handshake (R20). */
	readonly incarnation = uuidv7();
	readonly compression: Compression | undefined;
	/** The host's store, if it has one. */
	readonly store: ChordStore | undefined;
	/** Its host data gate: host data operations one at a time, activations' load phases kept out while one runs. */
	readonly hostData = new HostDataGate();
	/** The telemetry adapter: root spans start on it, carriers from links are extracted with it. */
	readonly telemetry: TelemetryContext;
	/** The `chord.host` attribute of this host's spans: its address key, `client` without an address. */
	readonly spanHost: string;
	/** Chord's instruments on the adapter's metrics: the host's own counts (links, holds, calls, commits). */
	readonly metrics: ChordMetrics;
	/** Where a request goes: here, over a route, or over the parent link. */
	readonly destination: Destination;
	/**
	 * Remote references failed for a part past a link's limits: on no link's path (no reconnect holds them, no route
	 * resolves for them) until `ref.retry()` places them anew; ended at `close` like the others.
	 */
	readonly unplaced = new Path(() => {});
	/** The downstream origins this host relays holds for, by their number on upstream links (never reused). */
	readonly relays = new Map<number, ProviderSide>();
	/** The telemetry of this host's work under a context without a span (`#counted`); none without an adapter. */
	readonly #counting: TelemetrySpan | undefined;
	readonly #activity: Activity;
	readonly #principalKey: PrincipalKeyFunction<P> | undefined;
	readonly #principalAttributes: PrincipalAttributes<P> | undefined;
	readonly #revocationKeys: RevocationKeys;
	/** The presence list of each type someone asked about (`references`), by type name. */
	readonly #references = new Map<string, References>();
	readonly #onError: (error: HostError) => void;
	/** The served types, plugins and registries, and the publication of them. */
	readonly #served: Publication<P>;
	/** Its objects by identity and where its references bind. */
	readonly #placement: Placement<P>;
	readonly #reload: HostReload<P>;
	/** This host as staging sees it: whom it acts as, its address and its presence lists. */
	readonly #staging: StagingHost;
	/** The requests waiting unbound after the publication (in the index, and registry readers), reported after 5 s. */
	readonly #clock = new UnboundClock((error) => this.report(error));
	/** The requests that cannot bind yet, by name: before the publication all of them, then those left unbound. */
	readonly #unbound = new UnboundIndex(this.#clock);
	/** Every open link: children, routes and the parent. */
	readonly #links = new Set<HostLink>();
	/** Where holds go that are not served here and not routed: the parent link, across reconnects. */
	readonly #parent = new Path(() => {});
	readonly #routes = new Map<string, Route>();
	#nextOrigin = 1;
	/** Aborted when the host closes: the context of every route's `resolve`, and the end of waiting `host.registry`s. */
	readonly #routing = new AbortController();
	readonly #heartbeat: { readonly ping: number; readonly close: number };
	readonly #roots = new RootScopes(this);
	/** The one heartbeat timer, running while the host has a link. */
	#ticking: ReturnType<typeof setInterval> | undefined;
	#state: "new" | "loading" | "loaded" | "closed" = "new";
	/** The one closing, which every `close` returns. */
	#closing: Promise<void> | undefined;

	constructor(options: HostOptions<P>) {
		this.address = options.address;
		this.principal = options.principal;
		this.#principalKey = options.principalKey;
		this.#principalAttributes = options.principalAttributes;
		this.#onError = options.onError;
		this.telemetry = options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
		this.spanHost = hostAttribute(this.address);
		this.metrics = chordMetrics(this.telemetry.metrics);
		const metrics = this.telemetry.metrics;
		this.#counting = untraced(this.telemetry) || metrics === undefined ? undefined : countingOnly(metrics);
		this.batch = new Batch((error) => this.report(error), this.telemetry.metrics);
		this.compression = options.compression;
		this.#activity = new Activity(this.batch);
		// `revokedBy` is called with this host's principals only, the `P`s its links stamp.
		this.#revocationKeys = new RevocationKeys(options.revokedBy as RevokedBy<Principal, JsonValue> | undefined);
		const close = options.closeTimeout ?? 30_000;
		const reload = Math.min(close, options.reloadDrainTimeout ?? 5_000);
		this.timeouts = { close, ready: options.readyTimeout ?? 60_000, reload };
		this.#heartbeat = { ping: options.heartbeat?.ping ?? 15_000, close: options.heartbeat?.close ?? 30_000 };
		this.callWindow = options.callWindow ?? 10_000;
		this.eventWindow = options.eventWindow ?? 32;
		this.events = new HostEvents(this.metrics, (error) => this.report(error));
		this.destination = new Destination(this.address, this.#routes, this.#parent);
		// Chord's own: `openStore` made it.
		this.store = options.store as ChordStore | undefined;
		this.store?.attach({ failed: (error) => this.#storageFailed(error), batch: this.batch });
		this.#served = new Publication(this.batch, (error) => this.report(error), this.#clock);
		this.#placement = new Placement(this, this.#served, this.#unbound, this.#principalKey);
		// Setups get presence lists of this host's `P`; staging passes them on as they are.
		const references = (Type: Contract) => this.references(Type);
		this.#staging = {
			principal: this.principal,
			address: this.address,
			references: references as StagingHost["references"],
			principalKey: (principal, context) => this.principalKeyOf(principal, context),
		};
		this.#reload = new HostReload(this, this.#served, this.#placement, this.#staging);
	}

	async load(facets: readonly PluginFacet<P>[], context: Context): Promise<LoadReport> {
		this.batch.assertOutside("load");
		this.assertOpen();
		if (this.#state !== "new") throw new Error("load runs once per host");
		checkPluginNames(facets);
		this.#state = "loading";
		const parent = context.telemetry;
		if (untraced(parent)) return this.#load(facets, context);
		return chordSpans(parent)("chord.load", { "chord.host": this.spanHost, plugins: facets.length }, async (span) => {
			try {
				const report = await this.#load(facets, withTelemetry(span, context));
				span.setAttributes({ failed: report.failed.length });
				return report;
			} catch (error) {
				ended(span, "load_failed", error, context.abortSignal);
				throw error;
			}
		});
	}

	/** `load`'s steps under its span: the setups, the publication, then the start barrier. */
	async #load(facets: readonly PluginFacet<P>[], context: Context): Promise<LoadReport> {
		const served = this.#served;
		const staged = emptyStaged();
		const loaded = new Map<string, PluginFacet<P>["facet"]>();
		const failed: PluginFailure[] = [];
		// A name given twice is refused the second time whether or not the first staged.
		const given = new Set<string>();
		// In the given order: of two plugins serving one name, the later is left out.
		for (const plugin of facets) {
			const twice = given.has(plugin.name);
			given.add(plugin.name);
			const error = twice ? loadedTwice(plugin.name) : served.stage(staged, plugin, this.#staging);
			if (error === undefined) loaded.set(plugin.name, plugin.facet);
			else failed.push({ plugin: plugin.name, error });
		}
		served.types = staged.types;
		// The publication: the types and registries served, the facets' contributions and the first composition of
		// every served registry, in one batch, before any object activates.
		this.batch.commit(() => {
			served.publish(staged, loaded);
			served.composeAll();
		}, context);
		// After the batch: what waited for the publication is placed (the gate lasted only for the setups).
		served.markPublished();
		served.reportUndeclared();
		this.#unbound.wakeAll();
		const objects = this.startHostLifetime(context);
		await Promise.all(objects.map(({ firstOutcome }) => firstOutcome));
		if (this.#state === "loading") this.#state = "loaded";
		return { failed };
	}

	reload(facets: readonly PluginFacet<P>[], context: Context, options: ReloadOptions = {}): Promise<ReloadReport> {
		this.batch.assertOutside("reload");
		if (this.#state === "closed") return Promise.reject(this.closedError());
		if (this.#state !== "loaded") throw new Error("reload runs after load");
		checkPluginNames(facets);
		return this.#reload.run(facets, options.failed ?? [], context);
	}

	async get<C extends Contract>(
		Type: C,
		params: ParamsOf<C>,
		context: Context,
		options: GetOptions = {},
	): Promise<Reference<C>> {
		const binding = await this.acquire(Type, params, this.#own(), context, options);
		// The binding was built from `Type`'s members.
		return binding.reference as Reference<C>;
	}

	hold<C extends Contract>(Type: C, params: ParamsOf<C>, context: Context, options: GetOptions = {}): Reference<C> {
		this.batch.assertOutside("hold");
		// The binding was built from `Type`'s members; unbound, its grantable members are `undefined`.
		return this.#placement.hold(Type, params, this.#own(), context, options).reference as Reference<C>;
	}

	accept(link: Link, options: LinkOptions<P>, context: Context): void {
		this.assertOpen();
		this.#link(link, "child", options, context);
	}

	connect(link: Link, options: LinkOptions<P>, context: Context): void {
		this.assertOpen();
		if (this.#parent.link !== undefined) throw new Error("connect: this host has an open parent link");
		const parent = this.#link(link, "parent", options, context);
		if (parent.open) this.#parent.connected(parent);
	}

	route<N extends string, Q extends Params>(
		Kind: HostKind<N, Q>,
		options: RouteOptions<P, HostKind<N, Q>>,
		context: Context,
	): RouteHandle<HostKind<N, Q>> {
		this.assertOpen();
		if (this.#state !== "new") throw new Error("route: routes are declared before load");
		if (this.#routes.has(Kind.kind)) throw new Error(`route: ${Kind.kind} is routed already`);
		// The parent of the route's work: its `resolve`s and the holds and calls on its links, aborted when it closes.
		const routing = withAbortSignal(this.#routing.signal, context);
		// A route calls `authorize` with the principals of holds on this host, `P`s, and addresses of `Kind`.
		const route = new Route(
			Kind as unknown as HostKind,
			options as unknown as RouteOptions<Principal, HostKind>,
			this,
			routing,
		);
		this.#routes.set(Kind.kind, route);
		return {
			retry: (address) => route.retry(address.key),
			recover: (address) => route.recover(address.key),
			suspend: (address) => route.suspend(address.key),
		};
	}

	revoke(revocation: R, context: Context): void {
		const site: RevocationSite = {
			objects: this.#placement.objects,
			unbound: this.#unbound,
			links: this.#links,
			keys: this.#revocationKeys,
			pathHolders: () => this.#pathHolders(),
			isOwn: (principal, scope) => this.#isOwn(principal, scope),
		};
		const count = revokeAll(site, revocation, context);
		const parent = context.telemetry;
		// Recorded after the work: a revocation is synchronous, its span only says what it ended.
		if (!untraced(parent)) {
			const attributes = { "chord.host": this.spanHost };
			void chordSpans(parent)("chord.revoke", attributes, (span) => span.setAttributes({ count }));
		}
	}

	get activity(): Watchable<ActivityCounts> {
		// Its value is an `ActivityCounts`.
		return this.#activity as unknown as Watchable<ActivityCounts>;
	}

	references<C extends Contract>(Type: C): Watchable<readonly Presence<C, P>[]> {
		let references = this.#references.get(Type.name);
		if (references === undefined) {
			references = new References(this.batch);
			for (const object of this.#placement.objects.values()) {
				if (object.served.contract.name !== Type.name) continue;
				for (const holder of object.holders) if (holder.listed) references.record(object, holder);
			}
			this.#references.set(Type.name, references);
		}
		// Entries of `Type`'s objects, acting as `P`s.
		return references as unknown as Watchable<readonly Presence<C, P>[]>;
	}

	async registry<C, V>(R: Registry<C, V>, context: Context, options: GetOptions = {}): Promise<RegistryValue<V>> {
		this.batch.assertOutside("registry");
		this.assertOpen();
		this.assertLoadCalled(`registry ${R.name}`);
		return this.#served.value(this, this.#routing.signal, R, context, options);
	}

	exportHostData(address: Address, context: Context): AsyncIterableIterator<ArchivePart> {
		return exportHostData(this.#dataSite("exportHostData").store, address, context);
	}

	async importHostData(
		parts: AsyncIterable<unknown> | Iterable<unknown>,
		context: Context,
		options: HostImportOptions = {},
	): Promise<HostDataCounts> {
		return importInto(this.#dataSite("importHostData"), parts, context, options);
	}

	async deleteHostData(address: Address, context: Context, options: HostDeleteOptions = {}): Promise<HostDataCounts> {
		const site = this.#dataSite("deleteHostData");
		const { plugin } = options;
		if (plugin === undefined) return deleteFrom(site, address, context);
		if (!this.#served.plugins.has(plugin)) {
			throw invalid("args", `deleteHostData: plugin "${plugin}" is not loaded here`);
		}
		// A plugin's data is what the types it serves own: their names are the owners in the store.
		const owners = new Set<string>();
		for (const [name, served] of this.#served.types) if (served.plugin === plugin) owners.add(name);
		return deleteFrom(site, address, context, owners);
	}

	/** What a host data operation needs of this host; `released/closed` once closed, `invalid/args` without a store. */
	#dataSite(what: string): HostDataSite {
		this.batch.assertOutside(what);
		// A closed host detached its store, which may serve another host by now: its gate and objects are not ours.
		this.assertOpen();
		const { store } = this;
		if (store === undefined) throw invalid("args", `${what}: the host has no store`);
		return {
			store,
			batch: this.batch,
			gate: this.hostData,
			objects: () => this.#placement.objects.values(),
			activate: async (owner, context) => {
				const served = this.#served.types.get(owner);
				if (served === undefined || served.kind !== "local") return undefined;
				const reference = await this.get(served.contract, {}, context);
				return () => reference.release();
			},
		};
	}

	async root<T>(fn: (ctx: Ctx<P>) => Promise<T>, context: Context, options: RootOptions<P> = {}): Promise<T> {
		this.batch.assertOutside("root");
		this.assertOpen();
		// The scope's ctx acts as `principal`, a `P`: an explicit `undefined` runs anonymous (an HTTP request nobody
		// authenticated), only an omitted one takes the host's.
		const principal = "principal" in options ? options.principal : this.principal;
		const run = fn as (ctx: Ctx) => Promise<T>;
		const trace = options.trace;
		if (trace === undefined || untraced(this.telemetry))
			return this.#roots.run(run, principal, this.#counted(context));
		const attributes = { "chord.host": this.spanHost, ...trace.attributes };
		return this.telemetry.startSpan({ name: trace.name, attributes }, async (span) => {
			try {
				return await this.#roots.run(run, principal, withTelemetry(span, context));
			} catch (error) {
				ended(span, "trace_failed", error, context.abortSignal);
				throw error;
			}
		});
	}

	principalAttributes(principal: P | undefined, context: Context): Readonly<SpanAttributes> {
		if (principal === undefined) return NO_ATTRIBUTES;
		if (this.#principalAttributes !== undefined) return this.#principalAttributes(principal);
		return { "chord.principal": capped(principalKey(principal, context, this.#principalKey)) };
	}

	/**
	 * The names requests here wait for unbound that no plugin here serves (types and registries: `not_served`), sorted;
	 * a name served at another version (`version`) is not among them.
	 */
	unservedNames(): string[] {
		return this.#served.unserved(this.#unbound.names());
	}

	/** How many objects here have an activation under way (`ChordObject.activating`). */
	activationsUnderWay(): number {
		return this.#placement.activationsUnderWay();
	}

	/** The registries with contributions here and no provider, each with the newest version contributed, by name. */
	undeclaredRegistries(): { readonly name: string; readonly version: number }[] {
		return this.#served.undeclaredRegistries();
	}

	/** The record of registry `name` on this host, made by its first use. */
	registryRecord(name: string): RegistryRecord {
		return this.#served.registryRecord(name);
	}

	async close(_context: Context): Promise<void> {
		this.batch.assertOutside("close");
		this.#closing ??= this.#close();
		return this.#closing;
	}

	/**
	 * Whether the host published its setups (`load`'s batch): until then requests made here and holds arriving wait in
	 * the unbound index, placed by the publication.
	 */
	get published(): boolean {
		return this.#served.published;
	}

	/**
	 * `request` cannot bind yet: indexed under `name` (the type or registry it waits for) until woken or ended, waiting
	 * for the publication (no `cause`) or for a provider that fits (`cause`).
	 */
	index(name: string, request: UnboundRequest, cause: FailureCause | undefined): void {
		this.#unbound.add(name, request, cause);
	}

	/**
	 * `binding`, whose object left it (its type removed, its version no longer bound or refused a member: slice 7b §6),
	 * waits unbound with `removal`'s cause under its type's name; a publication places it again.
	 */
	rewait(binding: Binding, Type: Contract, removal: Removal): void {
		this.#placement.rewait(binding, Type, removal);
	}

	/** `request` left the unbound index's wait for `name` (it ended, or a retry checks it again). */
	unindex(name: string, request: UnboundRequest): void {
		this.#unbound.delete(name, request);
	}

	/** Whether the host closes: its objects end through `close`, not through its links. */
	get closing(): boolean {
		return this.#state === "closed";
	}

	/** A reference to `Type` made by `caller`, once it is live (`host.get`, `ctx.get`); a getter that gives up releases it. */
	acquire(Type: Contract, params: unknown, caller: Caller, context: Context, options: GetOptions): Promise<Binding> {
		return this.#placement.acquire(Type, params, caller, context, options);
	}

	/** `waiting` on `target` as `context` makes it: old work's wait that cycles through its own drain is cut at once. */
	waitAsOldWork<T>(waiting: Promise<T>, target: ChordObject, contract: Contract, context: Context): Promise<T> {
		return this.#placement.waitAsOldWork(waiting, target, contract, context);
	}

	/** Adds `delta` to the keep-alive count of `kind` (`host.activity`), where the work happens. */
	count(kind: keyof ActivityCounts, delta: number): void {
		this.#activity.count(kind, delta);
	}

	/** `holder` references `object`: listed in its type's presence, if someone asked for it and it is listed. */
	referenced(object: ChordObject, holder: Holder, context: Context): void {
		if (holder.listed) this.#references.get(object.served.contract.name)?.add(object, holder, context);
	}

	/** `holders` of `object` ended: gone from its type's presence. */
	unreferenced(object: ChordObject, holders: Iterable<Holder>, context: Context): void {
		this.#references.get(object.served.contract.name)?.remove(holders, context);
	}

	/** Reports a background failure to `onError`; a throwing `onError` has nowhere left to report to. */
	report(error: HostError): void {
		try {
			this.#onError(error);
		} catch {
			// Nothing to do: teardowns and attempts go on.
		}
	}

	/** An unbound reference to an object of `Type` made by `caller`, declared by `dependent` (`undefined` for the host's own). */
	reference(Type: Contract, dependent: ChordObject | undefined, caller: Caller, options: GetOptions): Binding {
		return this.#placement.reference(Type, dependent, caller, options);
	}

	/** Binds `binding` to the object for (Type, params) where its host address puts it; the object, or `undefined` unbound. */
	bind(binding: Binding, Type: Contract, params: CheckedParams, context: Context): Target | undefined {
		return this.#placement.bind(binding, Type, params, context);
	}

	/** Where a hold arriving on `link` goes (`Destination.hold`: by the address it names); `released` once the host closed. */
	place(request: HoldRequest, link: HostLink, caller: Caller, context: Context): Placed {
		return this.#placement.place(request, link, caller, context);
	}

	/** What a hold placed here binds to, acting as `principal`: the object, or why it waits unbound. */
	serving(request: HoldRequest, params: unknown, principal: Principal, context: Context): Serving {
		return this.#placement.serving(request, params, principal, context);
	}

	/** The path a remote reference of `Type` with `params` acting as `principal` goes over now (`ref.retry()`). */
	pathOf(Type: Contract, params: ParamsOf<Contract>, principal: Principal | undefined): Path {
		return this.#placement.pathOf(Type, params, principal);
	}

	/** The `invalid/cycle` error of a cycle through `chain` from the activation `id` on, then `closing`. */
	cycle(chain: readonly string[], id: string, closing: readonly string[]): ChordError {
		return this.#placement.cycle(chain, id, closing);
	}

	/**
	 * The principal key of `principal` (`HostOptions.principalKey`): a route's admission keeps one decision per key, a
	 * facet keeps data per principal by it (`FacetHost.principalKey`).
	 */
	principalKeyOf(principal: Principal, context: Context): string {
		// Principals on this host are `P`s: its own, and the ones its links stamp.
		return principalKey(principal as P, context, this.#principalKey);
	}

	/** A new origin number for `side`, which relays holds upstream; registered in `relays` until it closes. */
	relayOrigin(side: ProviderSide): number {
		const origin = this.#nextOrigin++;
		this.relays.set(origin, side);
		return origin;
	}

	/**
	 * A route's link, its work under the route's `context`: registered with the host and its heartbeat; one closed
	 * already is returned closed. `opened` is told the peer's incarnation once its `hello` arrived.
	 */
	routeLink(
		link: Link,
		options: LinkOptions<Principal>,
		context: Context,
		opened?: (incarnation: string) => void,
	): HostLink {
		return this.#link(link, "route", options, context, opened);
	}

	/** A link completed its handshake: a route's address resolves again once if it drops. */
	linkOpened(link: HostLink): void {
		if (link.role !== "route") return;
		for (const route of this.#routes.values()) route.opened(link);
	}

	/**
	 * Forgets a link once it closed: the origins relaying to it, then the parent's path or its route's address are
	 * told; the heartbeat may stop.
	 */
	unlink(link: HostLink): void {
		this.#links.delete(link);
		for (const relay of this.relays.values()) relay.unlinked(link);
		if (this.#links.size === 0) {
			clearInterval(this.#ticking);
			this.#ticking = undefined;
		}
		if (link.role === "parent") this.#parent.disconnected(link);
		if (link.role === "route") for (const route of this.#routes.values()) if (route.closed(link)) break;
	}

	/** Moves `object` behind every object that went live before it (close ends in reverse); its backoff is over. */
	wentLive(object: ChordObject): void {
		this.#placement.wentLive(object);
	}

	/** Drops an ended object (once, before a next instance of its identity exists). */
	forget(object: ChordObject): void {
		this.#placement.forget(object);
	}

	/** Records a teardown for `identity`: its next attempt waits for it and for every earlier one still running. */
	ending(identity: string, teardown: Promise<void>): void {
		this.#placement.ending(identity, teardown);
	}

	/** What the next attempt for `identity` waits for: its previous instances' teardowns, if any still run. */
	endingOf(identity: string): Promise<void> | undefined {
		return this.#placement.endings.get(identity);
	}

	/** Throws `released/closed` once the host closed. */
	assertOpen(): void {
		if (this.#state === "closed") throw this.closedError();
	}

	/**
	 * A request of this host's own (`get`, `hold`, `registry`, a root's `ctx.get`) for `name` before its first `load`
	 * would wait for a publication nobody started: it throws `not_ready` at once (decision "Mistakes that wait are
	 * reported at once" (a)). Holds arriving on its links before `load` still wait for the publication (a worker
	 * connects first, W6).
	 */
	assertLoadCalled(name: string): void {
		if (this.#state !== "new") return;
		const fix = "call host.load first (a host with nothing to load calls load([]))";
		throw new ChordError({ code: "not_ready", message: `${name}: the host has not loaded; ${fix}` });
	}

	/** The error of a request made to a closed host. */
	closedError(): ChordError {
		return new ChordError({ code: "released", reason: "closed", message: "the host is closed" });
	}

	/** A reload's commit removed the types not in `kept`: their presence lists go. */
	forgetPresence(kept: ReadonlyMap<string, unknown>): void {
		for (const name of this.#references.keys()) if (!kept.has(name)) this.#references.delete(name);
	}

	/** The publication of `names` (types and registries): the requests waiting for them are placed. */
	wake(names: Iterable<string>): void {
		this.#unbound.wake(names);
	}

	/** The object of every host-lifetime type served here (empty params), created if there is none. */
	startHostLifetime(context: Context): ChordObject[] {
		return [...this.#served.types.values()]
			.filter((served) => served.kind === "local" && served.hostLifetime)
			.map((served) => this.#placement.objectOf(served, EMPTY_PARAMS, undefined, context.telemetry, context));
	}

	/** This host as the maker of its own references: its principal and incarnation. */
	#own(): Caller {
		return { principal: this.principal, incarnation: this.incarnation };
	}

	/** Whether `principal` is this host's own (by principal key): revocation never touches it. */
	#isOwn(principal: Principal, context: Context): boolean {
		const own = this.principal;
		if (own === undefined) return false;
		// Principals on this host are `P`s: its own, and the ones its links stamp.
		return (
			principalKey(own, context, this.#principalKey) === principalKey(principal as P, context, this.#principalKey)
		);
	}

	/**
	 * `context` for work this host does under it (a link's, a root scope's): one without a span carries this host's
	 * adapter's metrics (`countingOnly`), so the cost counters of that work reach the adapter (review L6).
	 */
	#counted(context: Context): Context {
		const counting = this.#counting;
		if (counting === undefined || context.telemetry !== NOOP_TELEMETRY_CONTEXT) return context;
		return withTelemetry(counting, context);
	}

	/** A new link of `role`, registered with the heartbeat while open. */
	#link(
		link: Link,
		role: LinkRole,
		options: LinkOptions<Principal>,
		context: Context,
		opened?: (incarnation: string) => void,
	): HostLink {
		const { principal, trusted = false, codec = binaryCodec } = options;
		const limits = linkLimits(trusted, options.limits);
		const made = new HostLink(
			this,
			link,
			{ role, principal, trusted, codec, limits, ...(opened === undefined ? {} : { opened }) },
			this.#counted(withoutAbortSignal(context)),
		);
		if (!made.open) return made;
		this.#links.add(made);
		if (this.#ticking === undefined) {
			const { ping, close } = this.#heartbeat;
			const every = Math.min(ping, close) / 10;
			let last = Date.now();
			this.#ticking = setInterval(() => {
				const now = Date.now();
				// A tick a whole interval late is time this process did not run (a sleeping laptop, a blocked event loop).
				const late = now - last - every;
				const paused = late >= every ? late : 0;
				last = now;
				for (const each of [...this.#links]) each.tick(now, paused, ping, close);
			}, every);
		}
		return made;
	}

	/**
	 * Closes the links, then ends every object at once and tears them down one by one, the last to go live first, after
	 * the endings already running.
	 */
	async #close(): Promise<void> {
		this.#state = "closed";
		this.#routing.abort(this.closedError());
		// Links first, children, routes, then the parent: no `gone` goes out for the objects ending below.
		const links = [...this.#links];
		for (const role of ["child", "route", "parent"]) for (const link of links) if (link.role === role) link.close();
		// Remote references end now: their parked calls reject `released`, no later link holds them.
		const closed = this.closedError();
		// Code outside objects stops at its next use of Chord: an `fn` waiting in `sleep(ms, ctx)` ends.
		this.#roots.close(closed);
		for (const holder of this.#pathHolders()) if (holder.kind === "remote") holder.lost(closed);
		// At the fence too: requests still waiting for a publication or a provider end as the others did, and gets
		// waiting for a publication that will not come fail now, not after the slow closes below (fix round 1).
		this.#unbound.close(closed);
		this.#clock.close();
		this.#served.release();
		this.backoff.clear();
		// Every object is sealed before any teardown releases a reference, so none ends in the background.
		const objects = [...this.#placement.objects.values()].reverse();
		const teardowns = objects.map((object) => object.stop());
		await Promise.all(this.#placement.endings.values());
		const failures: CloseFailed[] = [];
		for (const tearDown of teardowns) failures.push(...(await tearDown()));
		for (const object of objects) object.unbindSets();
		this.#served.clear();
		this.store?.detach();
		if (failures.length > 0) {
			const message = `host.close: ${failures.length} native close(s) threw`;
			throw new AggregateError(
				failures.map(({ error }) => error),
				message,
			);
		}
	}

	/** Every holder of the parent path, the unplaced one and every route's paths: this host's requests over links. */
	#pathHolders(): Upstream[] {
		const routed = [...this.#routes.values()].flatMap((route) => route.holders());
		return [...this.#parent.holders(), ...this.unplaced.holders(), ...routed];
	}

	/** The store stopped after a backend error (it tells the host once): reported, and the host closes. */
	#storageFailed(error: unknown): void {
		this.report({ kind: "storage_failed", error });
		this.#closing ??= this.#close();
		// The app's own `close` returns this closing and gets its failures.
		this.#closing.catch(() => {});
	}
}
