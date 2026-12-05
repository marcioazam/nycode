// The host's public types: what `createHost` takes, what `onError` gets, the `Host` interface and the reports of `load`
// and `reload`; the implementation is `ChordHost` (`host.ts`).

import type { SpanAttributes, TelemetryContext } from "@nycode/telemetry";
import type { Context } from "../context/index.ts";
import type { Address, Contract, HostKind, ParamsOf } from "../contracts/index.ts";
import type { Params } from "../contracts/internal.ts";
import type { FailureCause, Principal, PrincipalKeyFunction } from "../data/index.ts";
import type { TransactionCancelled } from "../documents/internal.ts";
import type { JsonValue } from "../json.ts";
import type { Codec, Compression, Link, PartLimits } from "../link/index.ts";
import type { Registry, RegistryValue } from "../registries/index.ts";
import type { RegistryError } from "../registries/internal.ts";
import type { LinkRole } from "../remote/internal.ts";
import type { BatchError } from "../state/internal.ts";
import type { ArchivePart } from "../store/archive/archive.ts";
import type { HostDataCounts, HostImportOptions } from "../store/archive/host-data.ts";
import type { Store } from "../store/store.ts";
import type { Watchable } from "../watch.ts";
import type { RevokedBy } from "./admission/revocation.ts";
import type { Ctx } from "./call-context/ctx.ts";
import type { RootOptions } from "./call-context/root.ts";
import type { ChordObject } from "./object/object.ts";
import type { Reference } from "./reference/reference/shapes.ts";
import type { PluginFacet } from "./reload/staging.ts";
import type { RouteHandle, RouteOptions } from "./routing/route.ts";
import type { UnboundLong } from "./routing/unbound-clock.ts";
import type { ActivityCounts } from "./status/activity.ts";
import type { Presence } from "./status/presence.ts";

/** What `createHost` takes; `R` is the app's revocation type (JSON). */
export type HostOptions<P extends Principal = Principal, R extends JsonValue = JsonValue> = {
	/** This host's address (`Session({ id })`): it serves only objects placed there. Without one, a client. */
	readonly address?: Address;
	/** Who this host acts as for its own requests; a host without one (a client) has none. */
	readonly principal?: P;
	/** The key of a principal in identities; L1's canonical JSON by default. The same function on every host. */
	readonly principalKey?: PrincipalKeyFunction<P>;
	/**
	 * The telemetry adapter (§29): this host's root spans (activations, closes, resolves, routines, methods called over
	 * links) and metrics, and the carriers its links extract; NOOP by default, which records nothing and costs one call
	 * per span site.
	 */
	readonly telemetry?: TelemetryContext;
	/**
	 * Who a span was for (decision "Who a span was for"): the attributes its method and call spans record for a
	 * principal, in place of the default `chord.principal` (its principal key, capped at 256 characters). Called for
	 * every span recorded with a principal: synchronous and cheap; caching, if any, is the hook's own. The same
	 * function on every host.
	 */
	readonly principalAttributes?: PrincipalAttributes<P>;
	/** Everything that fails in the background; every app handles it. */
	readonly onError: (error: HostError) => void;
	/** How long a native's close, and an ending object's running calls, are waited for; 30 s by default. */
	readonly closeTimeout?: number;
	/** How long an activation attempt, and a `get`, may take until the object is live; 60 s by default. */
	readonly readyTimeout?: number;
	/**
	 * How long a reload's restart keeps its old attempt open for old work (its calls, routed calls, its successor's
	 * readiness) before it is sealed and anything still running is cut off (`released`); 5 s by default, at most
	 * `closeTimeout`. Ends in seconds the waits Chord cannot see (a root opened without the method's `ctx`).
	 */
	readonly reloadDrainTimeout?: number;
	/**
	 * The heartbeat of every link: a link silent for `ping` ms (15 s by default) sends a `ping`; one silent for `close`
	 * ms (30 s by default), its handshake included, is closed.
	 */
	readonly heartbeat?: { readonly ping?: number; readonly close?: number };
	/**
	 * How many concurrent calls of one origin this host accepts on a link it was not given as trusted (its call window,
	 * announced in `hello`); 10,000 by default, a positive integer. On a trusted link it announces none (decision "Call
	 * windows only for untrusted links"): the app's own hosts never queue calls behind each other.
	 */
	readonly callWindow?: number;
	/**
	 * How many `event` messages of its own this host leaves unacknowledged per link and origin (decision "Events:
	 * fire-and-forget members"); 32 by default. A flush finding the window full drops that origin's events (counted):
	 * nothing waits for a slow consumer.
	 */
	readonly eventWindow?: number;
	/**
	 * What revokes a principal (§4): `host.revoke(r)` ends the objects and closes the child links of every principal
	 * `p` whose `revokedBy(p)` holds `r` (compared as canonical JSON). The same function on every host.
	 */
	readonly revokedBy?: RevokedBy<P, R>;
	/**
	 * A synchronous compressor (`nodeCompression` for Node): JSON parts above 16 KiB this host originates are deflated
	 * once, and deflated parts it owns inflated in place. Without one (a browser), nothing is compressed and deflated
	 * parts are inflated asynchronously, later messages of their link waiting in order.
	 */
	readonly compression?: Compression;
	/**
	 * The store persisted documents and tables live in (`openStore`); the app owns it and closes it after the host.
	 * One open host per store. A `storage_failed` of the store is reported once and closes the host.
	 */
	readonly store?: Store;
};

/** The span attributes recorded for a principal (`HostOptions.principalAttributes`): none, its key, or more. */
export type PrincipalAttributes<P extends Principal = Principal> = (principal: P) => Readonly<SpanAttributes>;

/** Where a reported part sits on its object: a routine (`on`, `onLive`) or a native, by kind, from 1 in declaration order. */
export type Position = { readonly kind: "on" | "onLive" | "native"; readonly position: number };

/**
 * What `onError` gets, by kind. `object` is the object's type, with its params key when it has params; `failure` is a
 * `FailureCause`, `error` the plain error.
 */
export type HostError =
	| BatchError
	| RegistryError
	| UnboundLong
	| TransactionCancelled
	| { readonly kind: "activation_failed"; readonly object: string; readonly failure: FailureCause }
	/** A live object failed at runtime (a `migrate` failing on access, a stored version newer than the code). */
	| { readonly kind: "object_failed"; readonly object: string; readonly failure: FailureCause }
	/** The host's store stopped after a backend error: the host closes itself (once). */
	| { readonly kind: "storage_failed"; readonly error: unknown }
	| { readonly kind: "close_failed"; readonly object: string; readonly native: Position; readonly error: unknown }
	| { readonly kind: "close_timeout"; readonly object: string; readonly native: Position }
	| { readonly kind: "drain_timeout"; readonly object: string }
	/**
	 * An event mapping for an older consumer threw (decision "Events: fire-and-forget members"): that emit is dropped for
	 * that version only; once per failure episode (the next mapped emit ends it).
	 */
	| {
			readonly kind: "event_mapping_failed";
			readonly object: string;
			readonly member: string;
			readonly version: number;
			readonly error: unknown;
	  }
	| { readonly kind: "protocol_error"; readonly error: unknown }
	/**
	 * The heartbeat closed a link whose peer stayed silent past `close` (slice 15 §4): a stalled or gone peer. Its
	 * holders here are `loading` until another link holds them again; once per closed link.
	 */
	| { readonly kind: "link_closed"; readonly reason: "heartbeat"; readonly role: LinkRole }
	| { readonly kind: "resolve_failed"; readonly address: string; readonly error: unknown }
	/**
	 * A derive's compute threw (its owner's, once per failure episode: the first failure after a value or after its
	 * creation; a value ends the episode); `member` when it is an exposed state member.
	 */
	| { readonly kind: "derive_failed"; readonly object: string; readonly member?: string; readonly error: unknown }
	/**
	 * A live read's run failed after its object went live (a row its code cannot read, a set nobody serves), once per
	 * failure episode (a good run ends it): the member is failed until then. `query` is the table's name for
	 * `self.query`, the named query's label for `self.liveQuery`, `self.count` and `self.list`. A list over an ordered
	 * member reports here only a failure of its path (its provider failed or ended), `query` the member's label
	 * (`app.source(g): ordered "rows"`); its source's own failures are `follow_failed`, once per source.
	 */
	| { readonly kind: "query_failed"; readonly object: string; readonly query: string; readonly error: unknown }
	/**
	 * A source followed over a changing source (`self.follow(over, attach)`) failed while live: the attach to the
	 * value given rejected, or its runtime failed its observer. Once per failure episode (its next attachment ends
	 * it): the member is failed until then, the object stays live. Also an ordered source (`self.ordered`, ERNDL-1317)
	 * that failed: its runtime's failure, or an attachment that rejected, was absent or was ended `failed`; once per
	 * episode for the source (its next value ends it), its lists failing quietly. Also a runtime's detach of an
	 * observation that threw (each time).
	 */
	| { readonly kind: "follow_failed"; readonly object: string; readonly error: unknown }
	/** A routine's call threw, or its source failed for good; `routine` is its kind and position. */
	| { readonly kind: "routine_failed"; readonly object: string; readonly routine: Position; readonly error: unknown }
	/** A job's `run` threw (not after an abort): its outcome is `failed { threw }`. */
	| {
			readonly kind: "job_failed";
			readonly object: string;
			readonly job: string;
			readonly id: string;
			readonly error: unknown;
	  }
	/** A job's `finish` threw: retried with backoff, blocked after five failures in a row. */
	| {
			readonly kind: "job_finish_failed";
			readonly object: string;
			readonly job: string;
			readonly id: string;
			readonly error: unknown;
	  }
	/** A persisted run was cut off five times in a row by crashes (D6): it ends `failed { restart_limit }`, `finish` runs. */
	| {
			readonly kind: "job_interrupted";
			readonly object: string;
			readonly job: string;
			readonly id: string;
			readonly restarts: number;
	  }
	/** A blocked run was dropped without `finish`: aborted, or its object ended. */
	| { readonly kind: "job_dropped"; readonly object: string; readonly job: string; readonly id: string }
	/**
	 * An attempt parked longer than `readyTimeout` (since `since`, `Date.now()` time), whatever its blocker: once per
	 * parking episode, naming the first blocker in declaration order (`waitingFor`, a reference's label or `registry
	 * <name>`) and its `state`; a diagnostic of a ring across hosts started at the same moment or a long wait (nothing
	 * fails).
	 */
	| {
			readonly kind: "parked_long";
			readonly object: string;
			readonly waitingFor: string;
			readonly state: "loading" | "failed";
			readonly since: number;
	  };

/**
 * What `accept` and `connect` take: the principal of the host at the other end, as this host stamps it; `trusted` skips
 * the message check on the link (IPC to the host's own processes; never grants the principal fields); the codec both
 * ends of the link use (`binaryCodec` by default); and the limits per part of what arrives on it (Q2: none on a
 * trusted link, 16 MiB on the wire and 64 MiB decoded otherwise, unless set).
 */
export type LinkOptions<P extends Principal = Principal> = {
	readonly principal: P;
	readonly trusted?: boolean;
	readonly codec?: Codec;
	readonly limits?: PartLimits;
};

/** What `host.get` and `host.hold` take besides the type, the params and the context. */
export type GetOptions = {
	/**
	 * A getter's deadline for its whole wait, and how long a call made while the reference is loading waits (the park
	 * deadline); the host's `readyTimeout` by default.
	 */
	readonly readyTimeout?: number;
};

/** A host. `P` is the app's principal type, `R` its revocation type. */
export interface Host<P extends Principal = Principal, R extends JsonValue = JsonValue> {
	/** This host's address (`HostOptions.address`); `undefined` on a client. */
	readonly address: Address | undefined;
	/** This run of the host, sent in every handshake (R20): a link's peer sees it as its calls' `ctx.incarnation`. */
	readonly incarnation: string;
	/**
	 * The attributes this host's spans record for `principal`: its `principalAttributes` hook's, else `chord.principal`,
	 * its principal key; none without a principal.
	 */
	principalAttributes(principal: P | undefined, context: Context): Readonly<SpanAttributes>;
	/**
	 * Runs every facet's setup and publishes what they declared in one batch (the types and registries served, the
	 * registries composed once, the contributions); holds that waited for the publication are placed after that batch,
	 * and a registry with contributions and no provider is reported (`registry_undeclared`). Then activates every
	 * served type with empty params and resolves when each has had its first outcome (the start barrier, decision (a)):
	 * live, failed by its own cause, parked with no blocker here still without its first outcome, or ended (failures go
	 * to `onError`). A plugin whose setup throws or is refused at declaration (a name given twice, a type or registry
	 * another plugin serves, a remote type here without principal or address, `checkAccepts`) is left out and reported
	 * (`failed`); it never closes the host. A name that is no npm name throws before anything changes. Runs once.
	 */
	load(facets: readonly PluginFacet<P>[], context: Context): Promise<LoadReport>;
	/**
	 * Reloads this host's plugins (slice 7b): `facets` is its complete new plugin set; a plugin in it and not loaded
	 * is added, one loaded with another facet value is changed (the same facet object is unchanged: untouched), one
	 * loaded and not in it is removed. Staging runs every new setup and every affected object's new factory against a
	 * recording `self`, per plugin: a plugin whose new code fails there keeps its old code (an added one is left out),
	 * and so does a changed plugin whose recorded requests would not bind because of it (the closure rule); both are
	 * reported (`failed`); `options.failed` names plugins the caller passes as their loaded facet because their new
	 * code failed before (a build, an evaluation): the same for the closure rule and the report. Then it commits in one
	 * batch (types, registries, contributions; a publication waking the requests for the names it serves) and every
	 * object of a changed or removed plugin takes its fate: restarted (its old attempt finishing old work first),
	 * retried, or ended (its type removed). Resolves with the report once every fate started (retries checked their
	 * dependencies; a restart reports what its readiness found at once; it does not wait for objects to go live).
	 * Reloads run one after another. Throws before `load` resolved and for a name that is no npm name (before anything
	 * changes); rejects `released/closed` after `close`; `context`'s abort before the commit rejects `aborted` and
	 * changes nothing, after it only ends the wait (`aborted`, its `details.committed` naming what the commit applied:
	 * `CommittedReload`).
	 */
	reload(facets: readonly PluginFacet<P>[], context: Context, options?: ReloadOptions): Promise<ReloadReport>;
	/**
	 * A reference once its object is live (and hydrated). It acts as the host's principal and goes where its type's host
	 * address puts it: here, over a route, or over the parent link (`Destination`). It waits while the reference is
	 * `loading`, `failed { transient }` or `failed { waiting }` until its `readyTimeout`, then rejects with the last
	 * cause and releases the reference; a broken failure rejects at once, and so does a get before `load` (`not_ready`).
	 */
	get<C extends Contract>(Type: C, params: ParamsOf<C>, context: Context, options?: GetOptions): Promise<Reference<C>>;
	/**
	 * A reference at once, following its object until released: loading, live, failed (retried as its object is) and
	 * loading again while its link is down; it never rejects. Throws at once only for invalid params and before `load`
	 * (`not_ready`). A type not served where it goes is `failed { waiting }` (bound when a publication serves it;
	 * reported `unbound_long` after 5 s); a `hostAddress` or route that refuses fails it broken. Its grantable members
	 * are `undefined` and `granted` empty until its first binding.
	 */
	hold<C extends Contract>(Type: C, params: ParamsOf<C>, context: Context, options?: GetOptions): Reference<C>;
	/**
	 * A link from a child: this host serves its remote types over it, every hold and call arriving on it acting as
	 * `principal`. `context` is the parent of the work arriving on it (its cancellation is dropped).
	 */
	accept(link: Link, options: LinkOptions<P>, context: Context): void;
	/**
	 * This host's parent link: remote types not served here and not routed are held over it, every such reference held
	 * again on a new one; holds arriving on it may name whom they act for. Throws while the previous one is open; once
	 * it closed (a drop), `connect` takes the next. `principal` is who the parent is.
	 */
	connect(link: Link, options: LinkOptions<P>, context: Context): void;
	/**
	 * How this host reaches hosts of `Kind` (called before `load`, once per kind): `authorize` admits every hold routed
	 * over it, `resolve` makes the link of an address, for a new hold, on `retry`, or once after a link that completed
	 * its handshake dropped while held (no timer). A rejected `resolve`, or a link closed before its handshake, fails the
	 * address's holders `failed { waiting }` (they stay on its path). With `admit` (slice 14 §2.3) nothing is resolved
	 * or forwarded for a principal before the route's decision allows it. `context` is the parent of the route's work
	 * (its `resolve`s, the holds and calls on its links, its admission's references), aborted for it when this host
	 * closes. Returns the address controls.
	 */
	route<N extends string, Q extends Params>(
		Kind: HostKind<N, Q>,
		options: RouteOptions<P, HostKind<N, Q>>,
		context: Context,
	): RouteHandle<HostKind<N, Q>>;
	/**
	 * Revokes `revocation` (§4, R10, R11), synchronously: every remote object whose principal it revokes (`revokedBy`)
	 * ends at once, whatever references remain (holders get `forbidden`, running calls are aborted, an activation is
	 * abandoned); every child link whose principal it revokes closes (never the parent, never this host's own
	 * principal); and every route link is sent `revoke`, which the host there applies with its own `revokedBy`. Nothing
	 * is replayed to links made later.
	 */
	revoke(revocation: R, context: Context): void;
	/**
	 * The references to objects of `Type` on this host (§19), one entry per reference: the object's params, the
	 * principal it acts as (remote types) and its origin, the incarnation of the host it was made for (two tabs are two
	 * origins). Changes in the batch where a reference binds or ends; a link drop is a departure.
	 */
	references<C extends Contract>(Type: C): Watchable<readonly Presence<C, P>[]>;
	/**
	 * The work keeping this host busy, for the app's supervisor: holds arriving over links and served here, method
	 * calls running, running jobs and lingering objects; published at most once per microtask turn with changes.
	 */
	readonly activity: Watchable<ActivityCounts>;
	/**
	 * Registry `R`'s composed value as `R`'s version sees it, for code outside objects, once it is usable: waits while it
	 * has no value (`unavailable/undeclared` without a provider, a first `compose` that threw, a version not served
	 * here: `contract_mismatch`) until its `readyTimeout`, then rejects with the last error; before `load` it rejects
	 * `not_ready` at once.
	 */
	registry<C, V>(R: Registry<C, V>, context: Context, options?: GetOptions): Promise<RegistryValue<V>>;
	/**
	 * Runs `fn` with a call context for code outside objects (a Durable tool, a CLI): the host's principal (or
	 * `options.principal`; an explicit `undefined` runs anonymous), this host's incarnation, `context`'s telemetry and signal, `ctx.get`. When `fn` settles or
	 * `context` aborts, the context is sealed: its signal aborted, `ctx.get` refused `released`, every reference it took
	 * released; an abort rejects at once. `host.close` seals the open ones; after it, `root` rejects `released`.
	 */
	root<T>(fn: (ctx: Ctx<P>) => Promise<T>, context: Context, options?: RootOptions<P>): Promise<T>;
	/**
	 * The records and rows of this host's store belonging to `address` (host-keyed documents, `host(...)` cells) as a
	 * store archive with `host` in its manifest, holding the store's commit queue while it is read. Throws
	 * `invalid/args` without a store, `released` once the host closed.
	 */
	exportHostData(address: Address, context: Context): AsyncIterableIterator<ArchivePart>;
	/**
	 * Imports a host's data archive (`exportHostData`'s) into this host's store in one commit,
	 * under `options.address` (a copy) or the archive's; data of that address refused, or replaced with `existing:
	 * "replace"`; older tables' rows migrated through their owners' histories. One operation at a time; activations
	 * wait while one runs; the live owners' lines are held and what they hold of the address is adopted in one batch
	 * (spec `docs/host-keyed/spec.md` §5). Rejects `invalid/args` without a store, for a refused archive or existing
	 * data; `released` once `context` aborted before the commit was admitted or once the host closed.
	 */
	importHostData(
		parts: AsyncIterable<unknown> | Iterable<unknown>,
		context: Context,
		options?: HostImportOptions,
	): Promise<HostDataCounts>;
	/**
	 * Deletes the records and rows belonging to `address` in one commit, coordinated as `importHostData`. With
	 * `options.plugin` (slice 14 §6), only what that plugin's objects own: the documents and tables of the types it
	 * serves here now (a session moving to another app drops the old app's data of it). Data under a type the plugin
	 * served before and serves no more (a renamed type) is not its any more and stays; a plugin not loaded here is
	 * `invalid/args`; a closed host rejects `released`.
	 */
	deleteHostData(address: Address, context: Context, options?: HostDeleteOptions): Promise<HostDataCounts>;
	/**
	 * Closes its links, seals its root scopes, then ends every object at once, then drains and closes them one by one,
	 * the last to go live first (reason `close`). Rejects with an `AggregateError` of the closes that threw.
	 */
	close(context: Context): Promise<void>;
}

/** What `host.deleteHostData` takes besides the address: the one plugin whose data of it is deleted. */
export type HostDeleteOptions = { readonly plugin?: string };

/** A plugin left out at `load`, or whose new code failed at a reload (it kept its old code, if it had any), and why. */
export type PluginFailure = { readonly plugin: string; readonly error: unknown };

/**
 * What a reload's commit applied, by plugin name: the `details.committed` of the `aborted` error of a reload whose
 * context aborted after its commit (the commit stands; only the wait for the report ended).
 */
export type CommittedReload = {
	readonly added: readonly string[];
	readonly changed: readonly string[];
	readonly removed: readonly string[];
	/** The plugins whose new code failed: they kept their old code (an added one was left out). */
	readonly failed: readonly string[];
};

/** What `host.reload` takes besides the plugin set: the plugins whose new code failed before it (a build, an evaluation). */
export type ReloadOptions = { readonly failed?: readonly PluginFailure[] };

/** What `load` did (decision "Per plugin at startup and reload"): the plugins it left out. */
export type LoadReport = { readonly failed: readonly PluginFailure[] };

/**
 * What a reload did (slice 7b §1): its plugins by change (those applied), the plugins whose new code failed, and what
 * every affected object did.
 */
export type ReloadReport = {
	readonly plugins: {
		readonly added: readonly string[];
		readonly changed: readonly string[];
		readonly removed: readonly string[];
	};
	readonly failed: readonly PluginFailure[];
	/** Every live, activating, parked or failed object of a changed or removed plugin, by its label. */
	readonly objects: readonly ReloadedObject[];
};

/**
 * One object's fate in a reload: `restarted` (its old attempt drained, sealed and closed with reason `reload`, a new
 * attempt on the new code), `ended` (its type is gone), `parked` (its new code waits for a failed dependency,
 * `cause`), or `retried` (it was failed, parked or activating: a new attempt runs on the new code).
 */
export type ReloadedObject = { readonly object: string } & (
	| { readonly kind: "restarted" }
	| { readonly kind: "ended" }
	| { readonly kind: "parked"; readonly cause: FailureCause }
	| { readonly kind: "retried" }
);

/**
 * What a hold placed here binds to (`serving`): its object, or why it waits unbound (`failed { waiting }`: not served,
 * another version, or placed elsewhere by the provider's code).
 */
export type Serving =
	| { readonly kind: "object"; readonly object: ChordObject }
	| { readonly kind: "waiting"; readonly cause: FailureCause };
