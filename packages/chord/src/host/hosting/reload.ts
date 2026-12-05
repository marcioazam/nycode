// A host's reloads (slice 7b), one after another: staging per plugin with the closure rule, the commit in one batch,
// each affected object's fate and the report.

import { awaitWithContext, type Context, withTelemetry } from "../../context/index.ts";
import type { Contract, ParamsOf } from "../../contracts/index.ts";
import { ChordError, type FailureCause, type Principal } from "../../data/index.ts";
import { capped, chordSpans, ended, untraced } from "../../telemetry.ts";
import type { Facet } from "../facet.ts";
import type { AnyHost } from "../host.ts";
import type { CommittedReload, PluginFailure, ReloadedObject, ReloadReport } from "../host-types.ts";
import type { Attempt } from "../object/attempt.ts";
import type { Served } from "../object/object/served.ts";
import type { ChordObject, ReloadFate } from "../object/object.ts";
import {
	addStaged,
	emptyStaged,
	type PluginFacet,
	type Recorded,
	type Request,
	recordFactory,
	type Staged,
	type StagedRegistry,
	type StagingHost,
} from "../reload/staging.ts";
import type { Placement } from "./placement.ts";
import { type Publication, unboundCause } from "./publication.ts";

/**
 * What a reload staged: the staged set, the facets of the plugins it applies, the plugins by change, those that failed,
 * and each affected object's fate.
 */
type ReloadPlan<P extends Principal> = {
	readonly staged: Staged;
	readonly facets: ReadonlyMap<string, Facet<P>>;
	readonly added: readonly string[];
	readonly changed: readonly string[];
	readonly removed: readonly string[];
	readonly failed: readonly PluginFailure[];
	readonly fates: readonly PlannedFate[];
};

/** One staging pass of a reload: its plan, or the plugins it found failing (staging runs again without their new code). */
type StagingPass<P extends Principal> =
	| { readonly kind: "staged"; readonly plan: ReloadPlan<P>; readonly recorded: readonly RecordedFactory[] }
	| { readonly kind: "failed"; readonly failed: ReadonlyMap<string, unknown> };

/** A recorded new factory of an object staging planned a fate for: whose new code it is, and what it declared. */
type RecordedFactory = { readonly plugin: string; readonly recorded: Recorded };

/** An affected object's fate, as staging decided it, with its new factory's requests as staging recorded them. */
type PlannedFate =
	| { readonly kind: "end"; readonly object: ChordObject }
	| {
			readonly kind: ReloadFate;
			readonly object: ChordObject;
			readonly served: Served;
			readonly requests: readonly Request[];
	  };

/**
 * A fate started by a reload's commit, for its report: a retry's new attempt is checked first, a restart reports what
 * its readiness found.
 */
type StartedFate =
	| { readonly object: string; readonly kind: "ended" }
	| {
			readonly object: string;
			readonly kind: "restarted" | "retried";
			readonly target: ChordObject;
			readonly attempt: Attempt;
	  };

/** The error of a plugin name given twice: the second is refused. */
export function loadedTwice(name: string): Error {
	return new Error(`plugin "${name}" is loaded twice`);
}

/** A host's reloads: its plugin set, its objects and the queue that runs them one after another. */
export class HostReload<P extends Principal> {
	readonly #host: AnyHost;
	readonly #served: Publication<P>;
	readonly #placement: Placement<P>;
	readonly #staging: StagingHost;
	/** The reloads, one after another (slice 7b §1): the last one's end, which the next one waits for. */
	#queue: Promise<void> = Promise.resolve();

	constructor(host: AnyHost, served: Publication<P>, placement: Placement<P>, staging: StagingHost) {
		this.#host = host;
		this.#served = served;
		this.#placement = placement;
		this.#staging = staging;
	}

	/** Runs a reload after the ones queued before it. */
	run(facets: readonly PluginFacet<P>[], before: readonly PluginFailure[], context: Context): Promise<ReloadReport> {
		const reload = this.#queue.then(() => this.#reload(facets, before, context));
		// The tail settles to nothing: a report kept as its value would keep a rejected facet's closure (its error).
		this.#queue = reload.then(
			() => {},
			() => {},
		);
		return reload;
	}

	/** One reload, after the previous one, in its span: each object's fate an event of it. */
	async #reload(
		facets: readonly PluginFacet<P>[],
		before: readonly PluginFailure[],
		context: Context,
	): Promise<ReloadReport> {
		const parent = context.telemetry;
		if (untraced(parent)) return this.#steps(facets, before, context);
		return chordSpans(parent)(
			"chord.reload",
			{ "chord.host": this.#host.spanHost, plugins: facets.length },
			async (span) => {
				try {
					const report = await this.#steps(facets, before, withTelemetry(span, context));
					for (const { object, kind } of report.objects)
						span.addEvent("chord.reload.fate", { object: capped(object), fate: kind });
					const { added, changed, removed } = report.plugins;
					const counts = { added: added.length, changed: changed.length, removed: removed.length };
					span.setAttributes({ ...counts, failed: report.failed.length, fates: report.objects.length });
					return report;
				} catch (error) {
					ended(span, "reload_failed", error, context.abortSignal);
					throw error;
				}
			},
		);
	}

	/** One reload's steps: staging, the commit, the fates, the report. */
	async #steps(
		facets: readonly PluginFacet<P>[],
		before: readonly PluginFailure[],
		context: Context,
	): Promise<ReloadReport> {
		this.#host.assertOpen();
		if (context.abortSignal?.aborted) throw reloadAborted();
		const plan = this.#stage(facets, before, context);
		// Aborted while it staged (a setup may abort it synchronously): nothing changed.
		if (context.abortSignal?.aborted) throw reloadAborted();
		const started = this.#commit(plan, context);
		const { added, changed, removed, failed } = plan;
		const plugins = { added, changed, removed };
		const committed: CommittedReload = { ...plugins, failed: failed.map(({ plugin }) => plugin) };
		const objects = await this.#report(started, committed, context);
		return { plugins, failed, objects };
	}

	/**
	 * Staging (slice 7b §2), synchronous (no request or arriving hold meets it half done), per plugin (decision "Per
	 * plugin at startup and reload"): a pass stages the new code (`#stagePass`); a plugin whose new code fails there
	 * (or failed `before`, passed as its loaded facet) keeps its old code (an added one is left out) and staging runs
	 * again without it; then a changed plugin whose recorded requests would not bind because of such a plugin keeps its
	 * old code too (`#closure`), until nothing more fails. Bounded by the number of plugins with new code.
	 */
	#stage(facets: readonly PluginFacet<P>[], before: readonly PluginFailure[], context: Context): ReloadPlan<P> {
		const failed = new Map(before.map(({ plugin, error }) => [plugin, error]));
		const given = new Map<string, Facet<P>>();
		// A name given twice: the second is refused, the first staged.
		const twice: PluginFailure[] = [];
		for (const { name, facet } of facets) {
			if (given.has(name)) twice.push({ plugin: name, error: loadedTwice(name) });
			else given.set(name, facet);
		}
		for (;;) {
			const pass = this.#stagePass(given, failed, context);
			if (pass.kind === "failed") {
				for (const [name, error] of pass.failed) failed.set(name, error);
				continue;
			}
			const kept = this.#closure(pass.plan, pass.recorded, failed);
			if (kept.size > 0) {
				for (const [name, error] of kept) failed.set(name, error);
				continue;
			}
			const failures = [...failed].map(([plugin, error]) => ({ plugin, error }));
			return { ...pass.plan, failed: [...twice, ...failures] };
		}
	}

	/**
	 * One staging pass: the loaded entries of the plugins kept as they are (unchanged, or failed: their setups not run
	 * again) first, then every other plugin's new code in the given order (one refused by a name the table has already
	 * fails), then the new factory of every object of a changed or removed plugin whose type is still served (a throw
	 * fails the plugin serving it). Its plan, or the plugins that failed.
	 */
	#stagePass(
		given: ReadonlyMap<string, Facet<P>>,
		failed: ReadonlyMap<string, unknown>,
		context: Context,
	): StagingPass<P> {
		const plugins = this.#served.plugins;
		const staged = emptyStaged();
		const failing = new Map<string, unknown>();
		const fresh: PluginFacet<P>[] = [];
		for (const [name, facet] of given) {
			const loaded = plugins.get(name);
			if (loaded !== undefined && (loaded.facet === facet || failed.has(name))) addStaged(staged, loaded.staged);
			else if (!failed.has(name)) fresh.push({ name, facet });
		}
		for (const plugin of fresh) {
			const error = this.#served.stage(staged, plugin, this.#staging);
			if (error !== undefined) failing.set(plugin.name, error);
		}
		if (failing.size > 0) return { kind: "failed", failed: failing };
		const applied = new Set(fresh.map(({ name }) => name));
		const removed = [...plugins.keys()].filter((name) => !given.has(name));
		const reloaded = new Set([...applied, ...removed]);
		const fates: PlannedFate[] = [];
		const recorded: RecordedFactory[] = [];
		for (const object of this.#placement.objects.values()) {
			if (!reloaded.has(object.served.plugin)) continue;
			const served = staged.types.get(object.served.contract.name);
			if (served === undefined || served.kind !== object.served.kind) {
				fates.push({ kind: "end", object });
				continue;
			}
			try {
				const declared = recordFactory(object, served, context);
				recorded.push({ plugin: served.plugin, recorded: declared });
				fates.push({ kind: object.reloadFate(), object, served, requests: declared.requests });
			} catch (error) {
				if (!failing.has(served.plugin)) failing.set(served.plugin, error);
			}
		}
		if (failing.size > 0) return { kind: "failed", failed: failing };
		const facets = new Map(fresh.map(({ name, facet }) => [name, facet]));
		const added = fresh.filter(({ name }) => !plugins.has(name)).map(({ name }) => name);
		const changed = fresh.filter(({ name }) => plugins.has(name)).map(({ name }) => name);
		const plan = { staged, facets, added, changed, removed, failed: [], fates };
		return { kind: "staged", plan, recorded };
	}

	/**
	 * The closure rule: the changed plugins (new code applied) of `plan` with a recorded request that would not bind in
	 * the staged table because of a plugin that failed in this reload: its name served there by such a plugin's old code,
	 * or not served at all while some plugin failed (what a failed setup would have served is unknown). Requests to
	 * another host are not checked (a rollout's rules). Each such plugin with the error it keeps its old code for.
	 */
	#closure(
		plan: ReloadPlan<P>,
		recorded: readonly RecordedFactory[],
		failed: ReadonlyMap<string, unknown>,
	): Map<string, unknown> {
		const kept = new Map<string, unknown>();
		if (failed.size === 0) return kept;
		for (const { plugin, recorded: declared } of recorded) {
			if (kept.has(plugin) || !plan.facets.has(plugin)) continue;
			for (const request of declared.requests) {
				const unbound = this.#unboundRequest(plan.staged, request, failed);
				if (unbound === undefined) continue;
				kept.set(plugin, new Error(`plugin "${plugin}": ${unbound}`));
				break;
			}
		}
		return kept;
	}

	/**
	 * Why `request` (of a new factory) would not bind in `staged` because of a plugin in `failed`; `undefined`
	 * when it binds, is placed on another host, or does not bind for another reason (it waits as any request does).
	 */
	#unboundRequest(staged: Staged, request: Request, failed: ReadonlyMap<string, unknown>): string | undefined {
		const name = request.kind === "type" ? request.contract.name : request.registry.name;
		const provider = request.kind === "type" ? staged.types.get(name)?.plugin : staged.registries.get(name)?.plugin;
		if (provider !== undefined && !failed.has(provider)) return undefined;
		if (request.kind === "type") {
			const { contract, params } = request;
			// A remote type the object reaches on another host: placed by the rollout's rules, not this host's.
			if (!this.#placedHere(contract, params)) return undefined;
			const served = staged.types.get(name);
			if (served !== undefined && this.#wouldBind(served, contract, params)) return undefined;
			return provider === undefined
				? `needs ${name} v${contract.version}, which no plugin serves now (a plugin failed)`
				: `needs ${name} v${contract.version}, which plugin "${provider}" serves on its old code`;
		}
		const served = staged.registries.get(name);
		if (served !== undefined && registryServes(served, request.registry.version)) return undefined;
		return provider === undefined
			? `needs registry ${name} v${request.registry.version}, which no plugin serves now (a plugin failed)`
			: `needs registry ${name} v${request.registry.version}, which plugin "${provider}" serves on its old code`;
	}

	/** Whether a request for `Type` with `params` goes here; a `hostAddress` that throws: not here (it fails at bind). */
	#placedHere(Type: Contract, params: ParamsOf<Contract>): boolean {
		try {
			return this.#host.destination.placedHere(Type, params);
		} catch {
			return false;
		}
	}

	/**
	 * Whether a request for `Type` with `params` binds to `served` as a real bind checks it (`bind`): its kind, version
	 * and fingerprint, and the provider's own host address; one whose `hostAddress` throws does not.
	 */
	#wouldBind(served: Served, Type: Contract, params: ParamsOf<Contract>): boolean {
		if (unboundCause(served, Type.kind, Type.name, Type.version, Type.fingerprint) !== undefined) return false;
		try {
			return this.#placement.misplaced(Type, served, params) === undefined;
		} catch {
			return false;
		}
	}

	/**
	 * The commit (slice 7b §3), one batch: the served types become the staged ones (an unchanged plugin's stay as
	 * they were), the removed plugins' registry providers go and the reloaded ones' are replaced, their facet
	 * contributions replaced by plugin, every changed registry composed once; a removed type's presence list goes.
	 * Then each object takes its fate (`#startFates`), host-lifetime objects of new types start, and the publication
	 * wakes the requests waiting for the names the reload serves.
	 */
	#commit(plan: ReloadPlan<P>, context: Context): readonly StartedFate[] {
		const { staged, changed, removed } = plan;
		const served = this.#served;
		const published = new Set(plan.facets.keys());
		// A kept plugin's types are its loaded ones, as they are: its objects are untouched.
		const types = staged.types;
		this.#host.batch.commit(() => {
			for (const name of [...changed, ...removed]) {
				const loaded = served.plugins.get(name)!;
				for (const registry of loaded.staged.registries.keys()) {
					if (staged.registries.get(registry)?.plugin !== name) served.registryRecord(registry).unserve();
				}
				for (const contribution of loaded.contributions) contribution.record.remove(contribution);
				served.plugins.delete(name);
			}
			served.types = types;
			served.publish(staged, plan.facets);
			for (const name of published) {
				for (const registry of staged.plugins.get(name)!.registries.keys()) {
					served.registryRecord(registry).composeServed();
				}
			}
		}, context);
		served.reportUndeclared();
		this.#host.forgetPresence(types);
		const names = new Set<string>();
		for (const [name, type] of types) if (published.has(type.plugin)) names.add(name);
		for (const [name, { plugin }] of staged.registries) if (published.has(plugin)) names.add(name);
		const started = this.#startFates(plan.fates);
		this.#host.startHostLifetime(context);
		this.#host.wake(names);
		return started;
	}

	/**
	 * Starts `fates` and returns them in their order, for the report: the removals first (a dependent whose new code
	 * still needs a removed provider then parks, decision 4), then the restarts and retries; then the restarts'
	 * readiness and successors, once every object has its new served type (their requests bind against the new code).
	 */
	#startFates(fates: readonly PlannedFate[]): StartedFate[] {
		const started = new Map<PlannedFate, StartedFate>();
		for (const fate of fates) if (fate.kind === "end") started.set(fate, this.#startFate(fate));
		for (const fate of fates) if (fate.kind !== "end") started.set(fate, this.#startFate(fate));
		for (const fate of fates) if (fate.kind === "restart") fate.object.startSuccessor();
		// Every fate started above.
		return fates.map((fate) => started.get(fate)!);
	}

	/**
	 * Starts one object's fate after the commit: a removed type's object ends, its holders waiting `not_served`; any
	 * other restarts or retries on its new served type, unless it ended meanwhile (reported `ended`).
	 */
	#startFate(fate: PlannedFate): StartedFate {
		const { object } = fate;
		if (fate.kind === "end") {
			const error = new ChordError({
				code: "unavailable",
				message: `${object.served.contract.name} is not served here`,
			});
			object.remove({ kind: "waiting", error });
			return { object: object.label, kind: "ended" };
		}
		// An earlier fate ran plugin code (abort listeners, watchers) that may have released this object's last reference.
		if (object.state.kind === "ended") return { object: object.label, kind: "ended" };
		const attempt = object.reload(fate.served, fate.kind, fate.requests);
		return { object: object.label, kind: fate.kind === "restart" ? "restarted" : "retried", target: object, attempt };
	}

	/**
	 * The report, once every retry had its first dependency check (a parked one reports why); a restart reports at once
	 * what its readiness found (its successor's own check follows the old attempt's end). `context`'s abort ends only
	 * this wait (`aborted`, its `details` naming what the commit applied: `committed`).
	 */
	async #report(
		started: readonly StartedFate[],
		committed: CommittedReload,
		context: Context,
	): Promise<ReloadedObject[]> {
		const checks = started.map(async (fate): Promise<ReloadedObject> => {
			if (fate.kind === "ended") return { object: fate.object, kind: fate.kind };
			const cause = await this.#checked(fate);
			return cause === undefined
				? { object: fate.object, kind: fate.kind }
				: { object: fate.object, kind: "parked", cause };
		});
		try {
			return await awaitWithContext(Promise.all(checks), context);
		} catch {
			const { added, changed, removed, failed } = committed;
			const details = {
				committed: { added: [...added], changed: [...changed], removed: [...removed], failed: [...failed] },
			};
			throw new ChordError({ code: "aborted", message: "reload: aborted after its commit", details });
		}
	}

	/**
	 * Why a restarted or retried object's new attempt waits, for the report: what a restart's readiness found, at once
	 * (its new attempt's own check follows the old attempt's end), also for a retry of an attempt that still waits for
	 * an open old attempt; otherwise its new attempt's first dependency check.
	 */
	#checked(fate: Extract<StartedFate, { readonly kind: "restarted" | "retried" }>): Promise<FailureCause | undefined> {
		const { target, attempt } = fate;
		if (fate.kind === "restarted" || target.openOldAttempt !== undefined)
			return Promise.resolve(target.readinessCause);
		return attempt.checked;
	}
}

/** The `aborted` error of a reload whose context aborted before its commit: nothing changed. */
function reloadAborted(): ChordError {
	return new ChordError({ code: "aborted", message: "reload: aborted" });
}

/** Whether registry provider `served` serves readers of `version`: its own, or an older one its `accepts` maps back. */
function registryServes(served: StagedRegistry, version: number): boolean {
	const provided = served.registry.version;
	return provided === version || (provided > version && served.provider.accepts?.[version]?.value !== undefined);
}
