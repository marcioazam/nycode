// Where a host's references go: its objects by identity (created with their first attempt, moved when they go live,
// dropped when they end), the references' bindings to them or to remote objects, and the endings new instances wait for.

import type { TelemetryContext } from "@nycode/telemetry";
import { BACKGROUND_CONTEXT, type Context, withoutAbortSignal } from "../../context/index.ts";
import type { Contract, ParamsOf } from "../../contracts/index.ts";
import { contractData } from "../../contracts/internal.ts";
import { ChordError, type FailureCause, type Principal, type PrincipalKeyFunction } from "../../data/index.ts";
import { asChordError, checkParams, identityKey, invalid, principalKey } from "../../data/internal.ts";
import type { HoldRequest, HostLink, Path } from "../../remote/internal.ts";
import { parentOf, untraced } from "../../telemetry.ts";
import { type Caller, withLinkedAbortSignal } from "../call-context/ctx.ts";
import type { AnyHost } from "../host.ts";
import type { GetOptions, Serving } from "../host-types.ts";
import { notLive } from "../object/attempt/activation.ts";
import type { Removal } from "../object/object/holder.ts";
import type { Served } from "../object/object/served.ts";
import { ChordObject } from "../object/object.ts";
import type { CheckedParams, Target } from "../reference/reference/target.ts";
import { Binding } from "../reference/reference.ts";
import { chainAttempts } from "../reload/old-work.ts";
import type { Placed } from "../routing/destination.ts";
import type { UnboundIndex } from "../routing/unbound.ts";
import { type Publication, unboundCause } from "./publication.ts";
import { SharedRemotes } from "./shared-remotes.ts";

/** No activation chain (Q5). */
const NO_CHAIN: readonly string[] = [];

/** A host's objects and the placement of its references. */
export class Placement<P extends Principal> {
	/** By identity, in the order they went live (the others where they were created). */
	readonly objects = new Map<string, ChordObject>();
	/** Teardowns still running, by identity: the next instance of an identity waits for its previous ones. */
	readonly endings = new Map<string, Promise<void>>();
	readonly #host: AnyHost;
	readonly #served: Publication<P>;
	readonly #unbound: UnboundIndex;
	readonly #principalKey: PrincipalKeyFunction<P> | undefined;
	readonly #shared = new SharedRemotes();

	constructor(
		host: AnyHost,
		served: Publication<P>,
		unbound: UnboundIndex,
		principalKey: PrincipalKeyFunction<P> | undefined,
	) {
		this.#host = host;
		this.#served = served;
		this.#unbound = unbound;
		this.#principalKey = principalKey;
	}

	/**
	 * A reference to `Type` made by `caller` for `host.hold` and getters: params checked at once (`invalid/params`,
	 * also before `load`), then placed (`#place`); before the host's publication it waits in the unbound index,
	 * `loading`, and the publication places it.
	 */
	hold(Type: Contract, params: unknown, caller: Caller, context: Context, options: GetOptions): Binding {
		this.#host.assertOpen();
		this.#host.assertLoadCalled(Type.name);
		const checked = checkParams(Type, params, context);
		const binding = this.#binding(Type, undefined, caller, options);
		const place = (): void => this.#place(binding, Type, checked, context);
		if (this.#served.published) place();
		else this.#wait(binding, Type.name, undefined, place);
		return binding;
	}

	/**
	 * A reference to `Type` made by `caller` (its principal, its origin's incarnation), once it is live (`host.get`,
	 * `ctx.get`): a hold, waited for up to the getter's one deadline, across reconnects and through `loading`,
	 * `failed { transient }` and `failed { waiting }`; a broken failure rejects at once, the deadline with the last
	 * failure's error. A getter that gives up releases its reference.
	 */
	async acquire(
		Type: Contract,
		params: unknown,
		caller: Caller,
		context: Context,
		options: GetOptions,
	): Promise<Binding> {
		const host = this.#host;
		host.batch.assertOutside("get");
		const binding = this.hold(Type, params, caller, context, options);
		const timeout = options.readyTimeout ?? host.timeouts.ready;
		const expired = new AbortController();
		const waiting = withLinkedAbortSignal(expired.signal, context);
		const deadline = setTimeout(() => expired.abort(binding.lastFailure ?? notLive(binding.label, timeout)), timeout);
		try {
			// Old work's getter whose target's activation waits on that work's own drain fails at once (rule 6).
			const target = binding.target;
			const live = binding.live(waiting.context);
			await (target instanceof ChordObject ? this.waitAsOldWork(live, target, Type, context) : live);
			return binding;
		} catch (error) {
			binding.release();
			throw error;
		} finally {
			clearTimeout(deadline);
			waiting.release();
		}
	}

	/**
	 * `waiting` (a getter's or a gate's wait on `target`, for `contract`'s version) as `context` makes it: as old work it
	 * is cut at once with `unavailable/reload_cycle` when it cycles through that work's own drain (`ReloadCycles`);
	 * otherwise as it is.
	 */
	waitAsOldWork<T>(waiting: Promise<T>, target: ChordObject, contract: Contract, context: Context): Promise<T> {
		const host = this.#host;
		if (!host.oldWork.of(context)) return waiting;
		const chain = chainAttempts(context);
		return chain.size === 0 ? waiting : host.reloadCycles.wait(waiting, target, contract, chain);
	}

	/**
	 * An unbound reference to an object of `Type` made by `caller`, declared by `dependent` (`undefined` for
	 * `host.get`, `host.hold` and `ctx.get`).
	 */
	reference(Type: Contract, dependent: ChordObject | undefined, caller: Caller, options: GetOptions): Binding {
		this.#host.assertOpen();
		return this.#binding(Type, dependent, caller, options);
	}

	/**
	 * `binding`, whose object left it (its type removed, its version no longer bound or refused a member: slice 7b §6),
	 * waits unbound with `removal`'s cause under its type's name; a publication places it again.
	 */
	rewait(binding: Binding, Type: Contract, { params, cause, context }: Removal): void {
		this.#wait(binding, Type.name, cause, () => this.#place(binding, Type, params, context));
	}

	/**
	 * Binds `binding` to the object for (Type, params) as its principal where its host address puts it (`Destination`):
	 * the object here, created with its first attempt if there is none, or a remote object held over its path. Placed
	 * here, the check is only against the type served here: not served (or of the other kind) or not at the caller's
	 * version and fingerprint, the reference waits unbound, `failed { waiting }`, indexed under the type's name. Returns
	 * the object it bound to; throws as `Destination.reference` does (a broken refusal).
	 */
	bind(binding: Binding, Type: Contract, params: CheckedParams, context: Context): Target | undefined {
		const { principal } = binding.caller;
		const placed = this.#host.destination.reference(Type, params.params, principal, context);
		if (placed.kind === "path") {
			return this.#shared.bind(this.#host, binding, Type, params, placed.path, placed.address, context);
		}
		const served = this.#served.types.get(Type.name);
		const unbound =
			unboundCause(served, Type.kind, Type.name, Type.version, Type.fingerprint) ??
			this.misplaced(Type, served!, params.params);
		if (unbound !== undefined) {
			// Old work never waits for a code update (rule 2): a version the new code dropped binds the object while its
			// open old attempt still serves it, and fails at once otherwise.
			if (unbound.error.code === "contract_mismatch" && this.#host.oldWork.of(context)) {
				const object = this.objects.get(this.#identity(served!, params, principal, context));
				if (object === undefined || !object.oldServes(Type.version, Type.fingerprint)) throw unbound.error;
				binding.bind(object);
				return object;
			}
			this.#wait(binding, Type.name, unbound, () => this.#place(binding, Type, params, context));
			return undefined;
		}
		// An anonymous scope (an HTTP request nobody authenticated) is no principal a remote type's factory can serve
		// (Opus's build review F5): refused, never bound as the host.
		if (served!.kind !== "local" && principal === undefined) {
			throw new ChordError({
				code: "forbidden",
				message: `${Type.name}: an anonymous caller gets no remote object`,
			});
		}
		// Checked above: served here at the caller's version.
		const object = this.objectOf(served!, params, principal, context.telemetry, context, NO_CHAIN, binding.dependent);
		binding.bind(object);
		// A getter waiting for a shared activation links to it (decision "Shared work").
		const activation = object.activationSpan;
		if (activation !== undefined && !untraced(context.telemetry)) context.telemetry.addLink({ context: activation });
		return object;
	}

	/** Where a hold arriving on `link` goes (`Destination.hold`: by the address it names); `released` once the host closed. */
	place(request: HoldRequest, link: HostLink, caller: Caller, context: Context): Placed {
		this.#host.assertOpen();
		return this.#host.destination.hold(request, link, caller.principal, context);
	}

	/**
	 * What a hold placed here binds to, acting as `principal`: the object, or why it waits unbound (`failed
	 * { waiting }`): a remote type not served here (`not_served`), not at the hold's version and fingerprint, or whose
	 * params put it on another host (code skew: `version`). Throws for a broken refusal: invalid params, an activation
	 * the hold's chain waits for (`invalid/cycle`, Q5). A new object keeps the hold's chain.
	 */
	serving(request: HoldRequest, params: unknown, principal: Principal, context: Context): Serving {
		const { type, version, fingerprint, chain = NO_CHAIN } = request;
		const served = this.#served.types.get(type);
		const unbound = unboundCause(served, "remote", type, version, fingerprint);
		if (unbound !== undefined) return { kind: "waiting", cause: unbound };
		// Checked above: a remote type served here.
		const remote = served as Extract<Served, { readonly kind: "remote" }>;
		const checked = checkParams(remote.contract, params, context);
		const misplaced = this.#host.destination.misplaced(remote.contract, checked.params);
		if (misplaced !== undefined) return { kind: "waiting", cause: { kind: "waiting", error: misplaced } };
		// The hold's carrier with this host's adapter: the first trigger of an object it creates.
		const trigger = parentOf(request.trace, this.#host.telemetry);
		const object = this.objectOf(remote, checked, principal, trigger, context, chain);
		const activation = object.activationId;
		if (activation !== undefined && chain.includes(activation)) throw this.cycle(chain, activation, [object.label]);
		return { kind: "object", object };
	}

	/**
	 * The path a remote reference of `Type` with `params` acting as `principal` goes over now: `ref.retry()` places a
	 * reference failed for a part past the limits anew (a route may have forgotten its old path). Throws as
	 * `Destination.reference` does, and `unavailable` for a type placed here now.
	 */
	pathOf(Type: Contract, params: ParamsOf<Contract>, principal: Principal | undefined): Path {
		// A retry has no context of its own: its admission checks count on none.
		const placed = this.#host.destination.reference(Type, params, principal, BACKGROUND_CONTEXT);
		if (placed.kind === "path") return placed.path;
		throw new ChordError({ code: "unavailable", message: `${Type.name} is placed here now` });
	}

	/**
	 * The `invalid/cycle` error of a cycle through `chain` (Q5): its entries from the activation `id` on, by label
	 * where the object is on this host ("…" for other hosts'), then `closing`.
	 */
	cycle(chain: readonly string[], id: string, closing: readonly string[]): ChordError {
		const labels = new Map([...this.objects.values()].map((each) => [each.activationId, each.label]));
		const cycle = chain.slice(chain.indexOf(id)).map((entry) => labels.get(entry) ?? "…");
		return invalid("cycle", `dependency cycle: ${[...cycle, ...closing].join(" → ")}`);
	}

	/**
	 * The provider's own host-address check of a remote `Type` placed here by the consumer's contract, against the one
	 * served (`invalid/host_address`, `waiting`: code skew); none when both have the same `hostAddress` (the consumer
	 * computed it with the provider's function) or the type is local. A provider's `hostAddress` that throws throws.
	 */
	misplaced(Type: Contract, served: Served, params: ParamsOf<Contract>): FailureCause | undefined {
		if (served.kind !== "remote" || contractData(Type).hostAddress === contractData(served.contract).hostAddress) {
			return undefined;
		}
		const error = this.#host.destination.misplaced(served.contract, params);
		return error === undefined ? undefined : { kind: "waiting", error };
	}

	/** How many objects here have an activation under way (`ChordObject.activating`). */
	activationsUnderWay(): number {
		let count = 0;
		for (const object of this.objects.values()) if (object.activating) count++;
		return count;
	}

	/** Moves `object` behind every object that went live before it (close ends in reverse); its backoff is over. */
	wentLive(object: ChordObject): void {
		this.objects.delete(object.identity);
		this.objects.set(object.identity, object);
		this.#host.backoff.delete(object.identity);
	}

	/** Drops an ended object (once, before a next instance of its identity exists). */
	forget(object: ChordObject): void {
		this.objects.delete(object.identity);
		this.#host.backoff.ended(object.identity);
	}

	/** Records a teardown for `identity`: its next attempt waits for it and for every earlier one still running. */
	ending(identity: string, teardown: Promise<void>): void {
		const previous = this.endings.get(identity);
		const ending = previous === undefined ? teardown : Promise.all([previous, teardown]).then(() => {});
		this.endings.set(identity, ending);
		void ending.then(() => {
			if (this.endings.get(identity) === ending) this.endings.delete(identity);
		});
	}

	/** A backoff window ended: the identity's object is retried; without one the entry goes. */
	due(identity: string): void {
		const object = this.objects.get(identity);
		if (object === undefined) this.#host.backoff.delete(identity);
		else object.attempt();
	}

	/**
	 * The object for `params` (checked by L1) and, for a remote type, `principal` (its key is part of the identity),
	 * created if there is none; its first attempt starts at once, or when its identity's backoff window ends. A new one
	 * keeps the activation chain it is created for (Q5): `chain` (a hold's), or that of `dependent`'s activation when
	 * an activation declared it, so its own holds over links carry that chain on. A new one's first activation span
	 * links to `trigger` (decision "Shared work").
	 */
	objectOf(
		served: Served,
		params: CheckedParams,
		principal: Principal | undefined,
		trigger: TelemetryContext,
		context: Context,
		chain: readonly string[] = NO_CHAIN,
		dependent?: ChordObject,
	): ChordObject {
		const { params: checked, key } = params;
		const identity = this.#identity(served, params, principal, context);
		let object = this.objects.get(identity);
		if (object === undefined) {
			// Shared by every getter: one getter's cancellation does not cancel it.
			const owner = served.kind === "local" ? undefined : principal;
			const created = dependent?.activationChain() ?? chain;
			object = new ChordObject(
				this.#host,
				served,
				checked,
				owner,
				key,
				identity,
				trigger,
				withoutAbortSignal(context),
				created,
			);
			this.objects.set(identity, object);
			if (!this.#host.backoff.waiting(identity)) object.attempt();
		}
		return object;
	}

	/** The identity of `served`'s object for `params` and `principal` (a remote type's includes its principal key). */
	#identity(served: Served, params: CheckedParams, principal: Principal | undefined, context: Context): string {
		if (served.kind === "local") return identityKey(served.contract, params.key);
		// A host serving remote types has a principal, which its references act as unless a link stamped its own (only
		// `P`s).
		return identityKey(served.contract, params.key, principalKey(principal as P, context, this.#principalKey));
	}

	/**
	 * Places a reference (`bind`); where it cannot go (a `hostAddress` or `authorize` that throws or refuses) fails it
	 * broken, until `ref.retry()` places it again. One woken after the host closed ends as the close ended the others.
	 */
	#place(binding: Binding, Type: Contract, checked: CheckedParams, context: Context): void {
		if (this.#host.closing) {
			binding.end(this.#host.closedError());
			return;
		}
		try {
			this.bind(binding, Type, checked, context);
		} catch (error) {
			const again = (): void => this.#place(binding, Type, checked, context);
			binding.refuse({ kind: "broken", error: asChordError(error, Type.name) }, again);
		}
	}

	/** Leaves `binding` unbound in the index under `name`: `cause` (`waiting`), or none before the publication. */
	#wait(binding: Binding, name: string, cause: FailureCause | undefined, place: () => void): void {
		binding.wait(cause, place, () => this.#unbound.delete(name, binding));
		this.#unbound.add(name, binding, cause);
	}

	/** A new reference's binding made by `caller`; its parked calls wait its `readyTimeout`. */
	#binding(Type: Contract, dependent: ChordObject | undefined, caller: Caller, options: GetOptions): Binding {
		const host = this.#host;
		const timeout = options.readyTimeout ?? host.timeouts.ready;
		return new Binding(Type, host.batch, dependent, caller, timeout, host.events);
	}
}
