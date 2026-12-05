// What a host serves: the published plugin set (its types, plugins and registries), the publication that places the
// requests which waited for it, and why a request does or does not fit what is served.

import { awaitWithContext, type Context } from "../../context/index.ts";
import type { Contract } from "../../contracts/index.ts";
import { ChordError, type FailureCause, type Principal } from "../../data/index.ts";
import { binds } from "../../data/internal.ts";
import type { Registry, RegistryValue } from "../../registries/index.ts";
import { type RegistryContribution, RegistryRecord, type RegistryValueSource } from "../../registries/internal.ts";
import type { Batch } from "../../state/internal.ts";
import { withLinkedAbortSignal } from "../call-context/ctx.ts";
import type { Facet } from "../facet.ts";
import type { AnyHost } from "../host.ts";
import type { GetOptions, HostError } from "../host-types.ts";
import { contributionOf } from "../members/members.ts";
import { notLive } from "../object/attempt/activation.ts";
import type { Served } from "../object/object/served.ts";
import {
	addStaged,
	type PluginFacet,
	type Staged,
	type StagedPlugin,
	type StagingHost,
	stagePlugin,
} from "../reload/staging.ts";
import type { UnboundClock } from "../routing/unbound-clock.ts";

/**
 * A published plugin: its facet (an unchanged reload passes the same object), what its setup staged (a reload that
 * keeps it uses it again, its setup not run) and its contributions in the registries' tables.
 */
export type LoadedPlugin<P extends Principal> = {
	readonly facet: Facet<P>;
	readonly staged: StagedPlugin;
	readonly contributions: readonly RegistryContribution[];
};

/** The set a host serves: published once by `load`, replaced plugin by plugin by each reload's commit. */
export class Publication<P extends Principal> {
	/** The served types by name: the published plugin set's (a reload's commit replaces it). */
	types = new Map<string, Served>();
	/** The published plugins by name: their facet (an unchanged one is the same object), registries and contributions. */
	readonly plugins = new Map<string, LoadedPlugin<P>>();
	/** Its registries by name, each made by its first use (a serve, a contribution or a reader). */
	readonly #registries = new Map<string, RegistryRecord>();
	readonly #batch: Batch;
	readonly #report: (error: HostError) => void;
	readonly #clock: UnboundClock;
	/** Resolved at the host's first publication (`load`'s batch), or its close. */
	readonly #ready = Promise.withResolvers<void>();
	#published = false;

	constructor(batch: Batch, report: (error: HostError) => void, clock: UnboundClock) {
		this.#batch = batch;
		this.#report = report;
		this.#clock = clock;
	}

	/**
	 * Whether the host published its setups (`load`'s batch): until then requests made here and holds arriving wait in
	 * the unbound index, placed by the publication.
	 */
	get published(): boolean {
		return this.#published;
	}

	/** The first publication happened (after `load`'s batch): what waited for it can be placed. */
	markPublished(): void {
		this.#published = true;
		this.#ready.resolve();
	}

	/** Lets what waits for the publication go on: the host closes, no publication will come. */
	release(): void {
		this.#ready.resolve();
	}

	/** Stages `plugin`'s new code into `staged`: the error that refuses it (its setup, a declaration, a name served twice). */
	stage(staged: Staged, plugin: PluginFacet<P>, host: StagingHost): unknown {
		try {
			return addStaged(staged, stagePlugin(plugin, host));
		} catch (error) {
			return error;
		}
	}

	/**
	 * Publishes the staged plugins of `facets` (by name), inside the publication's batch: the registries they serve
	 * served, their facet contributions entered into the tables (the types are the staged table's, set by the caller).
	 */
	publish(staged: Staged, facets: ReadonlyMap<string, Facet<P>>): void {
		for (const [name, facet] of facets) {
			const plugin = staged.plugins.get(name)!;
			for (const [registry, { registry: token, provider }] of plugin.registries) {
				this.registryRecord(registry).serve(token.version, provider);
			}
			const contributions = plugin.contributions.map(({ registry, value }) =>
				contributionOf(
					this.registryRecord(registry.name),
					{ plugin: name, type: undefined },
					registry.version,
					value,
				),
			);
			for (const contribution of contributions) contribution.record.add(contribution);
			this.plugins.set(name, { facet, staged: plugin, contributions });
		}
	}

	/**
	 * Registry `R`'s composed value as `R`'s version sees it, once it is usable: waits while it has no value
	 * (`unavailable/undeclared` without a provider, a first `compose` that threw, a version not served here:
	 * `contract_mismatch`) until the `readyTimeout`, then rejects with the last error. `closing` aborts when the host
	 * closes: the wait ends at once, `released/closed`, its timer with it.
	 */
	async value<C, V>(
		host: AnyHost,
		closing: AbortSignal,
		R: Registry<C, V>,
		context: Context,
		options: GetOptions,
	): Promise<RegistryValue<V>> {
		const timeout = options.readyTimeout ?? host.timeouts.ready;
		const expired = new AbortController();
		const waiting = withLinkedAbortSignal(expired.signal, context);
		let last: unknown;
		const deadline = setTimeout(() => expired.abort(last ?? notLive(`registry ${R.name}`, timeout)), timeout);
		const closed = (): void => expired.abort(host.closedError());
		closing.addEventListener("abort", closed, { once: true });
		try {
			await awaitWithContext(this.#ready.promise, waiting.context);
			host.assertOpen();
			const value = this.registryRecord(R.name).value(R.version);
			// Its values are the composition as `R`'s version has it, `V`.
			const usable = (): boolean => {
				const start = value.start();
				if (start.kind === "value" || start.last !== undefined) return true;
				last = start.error;
				return false;
			};
			if (!usable()) await untilUsable(value, usable, waiting.context);
			return value as RegistryValue<V>;
		} finally {
			clearTimeout(deadline);
			closing.removeEventListener("abort", closed);
			waiting.release();
		}
	}

	/** Composes every served registry once (the first publication, in its batch). */
	composeAll(): void {
		for (const record of this.#registries.values()) record.composeServed();
	}

	/** The record of registry `name` on this host, made by its first use. */
	registryRecord(name: string): RegistryRecord {
		let record = this.#registries.get(name);
		if (record === undefined) {
			record = new RegistryRecord(name, this.#batch, this.#report, this.#clock);
			this.#registries.set(name, record);
		}
		return record;
	}

	/**
	 * At each publication (`load`'s, a reload's commit), after its batch: every registry with contributions and no
	 * provider here is reported `registry_undeclared`, naming its contributors; again only once they change.
	 */
	reportUndeclared(): void {
		for (const record of this.#registries.values()) record.reportUndeclared();
	}

	/** The registries with contributions here and no provider, each with the newest version contributed, by name. */
	undeclaredRegistries(): { readonly name: string; readonly version: number }[] {
		const found: { readonly name: string; readonly version: number }[] = [];
		for (const record of this.#registries.values()) {
			const version = record.newestContribution;
			if (version !== undefined && record.providedVersion === undefined) found.push({ name: record.name, version });
		}
		return found.sort((a, b) => (a.name < b.name ? -1 : 1));
	}

	/** The names among `waiting` that no plugin here serves (types and registries); one served at another version is not. */
	unserved(waiting: readonly string[]): string[] {
		return waiting.filter(
			(name) => !this.types.has(name) && this.#registries.get(name)?.providedVersion === undefined,
		);
	}

	/** The host closed: its types, plugins (their factories' closures may keep objects' handles) and registries go. */
	clear(): void {
		this.types.clear();
		this.plugins.clear();
		for (const record of this.#registries.values()) record.close();
		this.#registries.clear();
	}
}

/**
 * Why a reference to a type of `kind` at `version` and `fingerprint`, placed here, cannot bind to `served` (the type of
 * that name served here): not served, or as the other kind (`unavailable`); another version or fingerprint
 * (`contract_mismatch`); `undefined` when it binds. Both wait for a publication: `failed { waiting }`.
 */
export function unboundCause(
	served: Served | undefined,
	kind: Contract["kind"],
	name: string,
	version: number,
	fingerprint: string,
): FailureCause | undefined {
	if (served === undefined || served.kind !== kind) {
		return { kind: "waiting", error: new ChordError({ code: "unavailable", message: `${name} is not served here` }) };
	}
	const { contract } = served;
	if (binds(served.provider, version, fingerprint)) return undefined;
	const message = `${name} v${version} does not match the served v${contract.version}`;
	return { kind: "waiting", error: new ChordError({ code: "contract_mismatch", message }) };
}

/**
 * Waits until `usable()` (a registry value's check, which records its last error) holds, checked at every change the
 * value tells its waiters of (after the batch that made it); rejects when `context` aborts or the value closes. It
 * waits on the value only while it runs.
 */
async function untilUsable(value: RegistryValueSource, usable: () => boolean, context: Context): Promise<void> {
	let changed = Promise.withResolvers<void>();
	const release = value.wait({
		dependencyMoved: () => queueMicrotask(() => changed.resolve()),
		// The value closed with its host: the wait ends with the close's error.
		closed: (error) => changed.reject(error),
	});
	try {
		while (!usable()) {
			await awaitWithContext(changed.promise, context);
			changed = Promise.withResolvers<void>();
		}
	} finally {
		release();
	}
}
