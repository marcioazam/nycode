// The grantable model's runner: runs a case against Chord and, after every step, compares each reference with the
// model and checks the invariants (state identity and notification, objects' lives, the unbound clock).

import { BACKGROUND_CONTEXT as ctx } from "../../../src/context/index.ts";
import type { Contract } from "../../../src/contracts/index.ts";
import { ChordError } from "../../../src/data/index.ts";
import { createHost, type Host, type HostError } from "../../../src/host/index.ts";
import type { PluginFacet } from "../../../src/host/reload/staging.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { failLive, Server, type TestPrincipal } from "../../support/hosts.ts";
import { testCodec } from "../../support/links.ts";
import { type Case, encode, keyedMembersAt, membersAt, poolOf, type Step, type Who } from "./case.ts";
import {
	callResult,
	checkCalls,
	compareAll,
	fits,
	grantInvariant,
	settle,
	subscribe,
	watchKeys,
	watchState,
} from "./checks.ts";
import {
	bindingOf,
	expected,
	expectedCall,
	keyedBinding,
	type Outcome,
	objectLives,
	sameDecision,
	thrown,
	type World,
	whoOf,
} from "./model.ts";
import {
	Access,
	type Busy,
	contractsOf,
	keyedContractsOf,
	keyedPlugin,
	Pinned,
	providerPlugin,
	type Shared,
	Values,
	worldPlugin,
} from "./plugins.ts";
import {
	type DynRef,
	delay,
	everyFollowed,
	type Failure,
	type Followed,
	type Held,
	type KeyedHeld,
	objects,
	type Run,
	unboundWaits,
} from "./run-state.ts";

/** Runs `spec`; the first failure, if any. */
export async function run(spec: Case, seed = 0): Promise<Failure | undefined> {
	let contracts: Contract[];
	let keyedContracts: Contract[];
	try {
		contracts = contractsOf(spec, `test.grantable-model.c${seed}`);
		keyedContracts = keyedContractsOf(spec, `test.grantable-model.k${seed}`);
	} catch (error) {
		return { step: -1, category: "declaration", message: String(error) };
	}
	unboundWaits.clear();
	objects.length = 0;
	const world: World = {
		provider: undefined,
		decisions: { server: { kind: "allow", granted: [] }, owner: { kind: "allow", granted: [] } },
		linkUp: true,
		base: {},
		broken: new Set(),
		keyed: { provider: undefined, docs: {} },
	};
	const shared: Shared = {
		world,
		factories: 0,
		live: new Map(),
		selves: new Map(),
		probes: new Map(),
		busy: undefined,
		documents: new Map(),
	};
	const errors: string[] = [];
	const report = (where: string) => (error: HostError) =>
		errors.push(`${where}: ${JSON.stringify(error)}`.slice(0, 300));
	const server = createHost<TestPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		onError: report("server"),
	});
	const client = createHost<TestPrincipal>({ onError: report("client") });
	const plugins = { world: worldPlugin(spec, keyedContracts, shared) };
	await server.load([plugins.world], ctx);
	await client.load([], ctx);
	const pinned = [...keyedMembersAt(spec, 1)].some((member) => member.startsWith("k"))
		? { ref: server.hold(Pinned, {}, ctx) as unknown as DynRef, memory: undefined }
		: undefined;
	const state: Run = {
		spec,
		world,
		shared,
		server,
		client,
		contracts,
		keyedContracts,
		consumers: new Map(),
		keyedConsumers: new Map(),
		pinned,
		plugins,
		link: connect(server, client),
		emitted: new Map(),
		emits: 0,
		errors,
	};
	const fail = (step: number, category: string, message: string): Failure => ({
		step,
		category,
		message: `${message}${errors.length > 0 ? `\nhost errors:\n  ${errors.slice(-5).join("\n  ")}` : ""}`,
	});
	try {
		for (const [index, step] of spec.steps.entries()) {
			const factoriesBefore = shared.factories;
			const equalDecision =
				step.kind === "decide" &&
				sameDecision(spec, world, world.decisions[step.who], step.decision) &&
				world.provider !== undefined;
			state.emitted = new Map();
			for (const followed of everyFollowed(state)) followed.frames = [];
			const outcome = await perform(state, step, index);
			if (outcome !== undefined) return fail(index, outcome.category, outcome.message);
			const mismatch = await settle(() => compareAll(state));
			if (mismatch !== undefined) return fail(index, mismatch.category, mismatch.message);
			for (const held of state.consumers.values()) {
				await subscribe(spec, held);
				held.received.length = 0;
			}
			for (const held of state.keyedConsumers.values()) await watchKeys(spec, held);
			if (equalDecision && shared.factories !== factoriesBefore)
				return fail(index, "rebuild", "an equal decision ran the factory again");
		}
		return undefined;
	} catch (error) {
		return fail(-1, "crash", String((error as Error)?.stack ?? error));
	} finally {
		for (const held of everyFollowed(state)) held.ref.release();
		pinned?.ref.release();
		shared.busy?.gate.resolve();
		await client.close(ctx);
		await server.close(ctx);
	}
}

/** Performs `step` and moves the model on: the world, then each consumer's expected view. */
export async function perform(state: Run, step: Step, index: number): Promise<Omit<Failure, "step"> | undefined> {
	const { spec, world, shared, server, client } = state;
	switch (step.kind) {
		case "serve": {
			const plugin = providerPlugin(spec, state.contracts, step.version, step.accepts, step.slow === true, shared);
			const before = { ...world, provider: world.provider };
			world.provider = { version: step.version, accepts: step.accepts };
			// A reload retries a failed object (§6 triggers).
			world.broken.clear();
			if (step.busy === true) {
				const found = await busyReload(state, plugin, before, index);
				if (found !== undefined) return found;
				break;
			}
			state.plugins.provider = plugin;
			await reload(state);
			break;
		}
		case "remove":
			world.provider = undefined;
			world.broken.clear();
			state.plugins.provider = undefined;
			await reload(state);
			break;
		case "kserve":
			world.keyed.provider = { version: step.version, accepts: step.accepts };
			// An attempt drops the in-memory documents its code no longer declares (`Documents.hydrate`): a member
			// declared again starts over from `initial()`.
			for (const member of Object.keys(world.keyed.docs))
				if (!keyedMembersAt(spec, step.version).has(member)) delete world.keyed.docs[member];
			state.plugins.keyed = keyedPlugin(spec, state.keyedContracts, step.version, step.accepts, shared);
			await reload(state);
			break;
		case "kremove":
			// A removed type's object ends: a later one starts its in-memory documents over (§7).
			world.keyed = { provider: undefined, docs: {} };
			state.plugins.keyed = undefined;
			await reload(state);
			break;
		case "hold": {
			const host = step.at === "local" ? server : client;
			const ref = host.hold(state.contracts[step.version - 1]!, {}, ctx) as unknown as DynRef;
			const held: Held = {
				id: step.id,
				version: step.version,
				at: step.at,
				...followed(`c${step.id} (v${step.version} ${step.at})`, ref),
				memory: { placeholders: true, granted: [], values: undefined },
				view: { status: "loading", granted: [], members: {} },
				handles: new Map(),
				subscribed: new Set(),
				received: [],
				lastGranted: [],
			};
			state.consumers.set(step.id, held);
			watchState(held, (call) => grantInvariant(spec, held, call));
			break;
		}
		case "khold": {
			const ref = server.hold(state.keyedContracts[step.version - 1]!, {}, ctx) as unknown as DynRef;
			const held: KeyedHeld = {
				id: step.id,
				version: step.version,
				...followed(`k${step.id} (v${step.version})`, ref),
				memory: undefined,
				bound: false,
				watches: new Map(),
			};
			state.keyedConsumers.set(step.id, held);
			watchState(held, () => {});
			break;
		}
		case "release":
			state.consumers.get(step.id)?.ref.release();
			state.consumers.delete(step.id);
			break;
		case "krelease":
			state.keyedConsumers.get(step.id)?.ref.release();
			state.keyedConsumers.delete(step.id);
			break;
		case "decide": {
			// Another decision retries a failed object or shows its denial (§6 "A failed admitted object follows its
			// admission"); an equal one does nothing.
			if (!sameDecision(spec, world, world.decisions[step.who], step.decision)) world.broken.delete(step.who);
			world.decisions[step.who] = step.decision;
			const access = await server.get(Access, {}, ctx);
			await access.set(null, ctx);
			access.release();
			break;
		}
		case "break": {
			const self = shared.selves.get(step.who);
			const bound = [...state.consumers.values()].some(
				(held) =>
					whoOf(held) === step.who &&
					bindingOf(spec, world, held).kind === "bound" &&
					(held.at === "local" || world.linkUp),
			);
			if (self === undefined || !bound) break;
			world.broken.add(step.who);
			failLive(objects, self, new ChordError({ code: "unavailable", message: "broke live" }));
			break;
		}
		case "retry": {
			const held = state.consumers.get(step.id);
			if (held === undefined || (held.at === "link" && !world.linkUp)) break;
			// A retry of a failed object's reference starts an attempt; of a waiting or denied one changes nothing here.
			if (bindingOf(spec, world, held).kind === "broken") world.broken.delete(whoOf(held));
			held.ref.retry();
			break;
		}
		case "drop":
			world.linkUp = false;
			state.link.close();
			break;
		case "reconnect":
			world.linkUp = true;
			state.link = connect(server, client);
			break;
		case "value": {
			world.base[step.member] = step.value;
			const values = await server.get(Values, {}, ctx);
			await values.set({ member: step.member, value: "" }, ctx);
			values.release();
			break;
		}
		case "kput": {
			const provider = world.keyed.provider;
			if (provider === undefined || !keyedMembersAt(spec, provider.version).has(step.member)) break;
			const docs = world.keyed.docs;
			docs[step.member] = { ...docs[step.member], [step.key]: step.value };
			const writer = (await server.get(state.keyedContracts[provider.version - 1]!, {}, ctx)) as unknown as {
				put(args: object, context: typeof ctx): Promise<unknown>;
				release(): void;
			};
			await writer.put({ member: step.member, key: step.key, value: step.value }, ctx);
			writer.release();
			break;
		}
		case "emit":
			for (const held of state.consumers.values()) await subscribe(spec, held);
			for (const [who, sources] of shared.live) {
				const sent = new Map<string, string>();
				for (const [member, { emit, shape }] of sources) {
					const value = `e${++state.emits}`;
					try {
						emit(encode(shape.a, value));
						sent.set(member, value);
					} catch {
						// A sealed attempt's source: nothing is emitted.
					}
				}
				state.emitted.set(who as Who, sent);
			}
			break;
		case "call": {
			const mismatch = await checkCalls(spec, world, state.consumers, index);
			if (mismatch !== undefined) return { category: "call", message: mismatch };
			break;
		}
	}
	expectAll(state);
	return undefined;
}

/** Moves every consumer's expected view on to the world as it is now. */
export function expectAll(state: Run): void {
	const { spec, world } = state;
	// An object nobody holds any more ends: its failure goes with it.
	for (const who of world.broken)
		if (!objectLives(spec, world, state.consumers.values(), who)) world.broken.delete(who);
	for (const held of state.consumers.values()) {
		const next = expected(spec, world, held, held.memory);
		held.view = next.view;
		held.memory = next.memory;
	}
	for (const held of state.keyedConsumers.values()) {
		const values = keyedBinding(spec, world, held.version);
		held.bound = values !== undefined;
		if (values !== undefined) held.memory = values;
	}
	if (state.pinned !== undefined) {
		const pin = [...keyedMembersAt(spec, 1)].find((member) => member.startsWith("k"))!;
		const values = keyedBinding(spec, world, 1);
		if (values !== undefined) state.pinned.memory = (values.get(`${pin}/a`) as { n: string }).n;
	}
}

/** Reloads the server with the run's plugins (an unchanged plugin is untouched). */
export async function reload(state: Run): Promise<void> {
	const { world, provider, keyed: keyedProvider } = state.plugins;
	const plugins = [
		world,
		...(provider === undefined ? [] : [provider]),
		...(keyedProvider === undefined ? [] : [keyedProvider]),
	];
	const report = await state.server.reload(plugins, ctx);
	if (report.failed.length > 0) throw new Error(`a plugin did not load: ${JSON.stringify(report.failed)}`);
}

/**
 * A `busy` serve: a call runs on the old provider while it reloads (the restart's old attempt stays open for it), and
 * every consumer calls each of its methods meanwhile. A call made while its reference shows a live binding waits at
 * the gate and runs on the new provider as the model says; one made while it fails or waits rejects at once; the call
 * already running gives its old answer (§21, rules of "Reload restarts every affected object").
 */
export async function busyReload(
	state: Run,
	plugin: PluginFacet<TestPrincipal>,
	before: World,
	index: number,
): Promise<Omit<Failure, "step"> | undefined> {
	const { spec, shared } = state;
	const blocker = findBlocker(state, before, `x${index}`);
	state.plugins.provider = plugin;
	if (blocker === undefined) {
		await reload(state);
		return undefined;
	}
	const busy: Busy = { entered: Promise.withResolvers(), gate: Promise.withResolvers() };
	shared.busy = busy;
	const running = callResult(blocker.handle(encode(blocker.shape.a, `x${index}`), ctx));
	const entered = await Promise.race([busy.entered.promise.then(() => true), delay(1000).then(() => false)]);
	if (!entered) {
		shared.busy = undefined;
		busy.gate.resolve();
		return { category: "busy", message: `${blocker.held.label} ${blocker.member}() never ran` };
	}
	const reloading = reload(state);
	// The restart's old attempt stays open for the running call; the reload commits before the drain.
	for (let round = 0; round < 200 && !objects.some((object) => object.deref()?.openOldAttempt !== undefined); round++)
		await delay(0);
	// What each reference shows when it calls: a failure rejects at once, and so does a grantable method its binding
	// does not grant; otherwise, live or loading, the call waits at the gate (or parks) and runs on the new provider.
	const parked: { held: Held; member: string; at: CalledAt; call: Promise<Outcome> }[] = [];
	for (const held of state.consumers.values()) {
		if (held.view.status === "loading") continue;
		for (const [member, shape] of membersAt(spec, held.version)) {
			const handle = methodHandle(spec, held, member);
			if (handle === undefined) continue;
			const at = calledAt(held.ref, poolOf(spec, member).grantable && !held.ref.granted.has(member));
			parked.push({ held, member, at, call: callResult(handle(encode(shape.a, `y${index}`), ctx)) });
		}
	}
	shared.busy = undefined;
	busy.gate.resolve();
	await reloading;
	expectAll(state);
	const settled = await settle(() => compareAll(state));
	if (settled !== undefined) return settled;
	const old = await running;
	if (!fits(blocker.want, old))
		return {
			category: "busy call",
			message: `${blocker.held.label} ${blocker.member}() running at the reload: expected ${JSON.stringify(blocker.want)}, saw ${JSON.stringify(old)}`,
		};
	for (const { held, member, at, call } of parked) {
		const got = await call;
		const after = expectedCall(spec, state.world, held, held.view, member, `y${index}`);
		const want = at === "failed" ? thrown("*") : after;
		// Without the grant when made: refused `forbidden` by the binding it was made on (over a link the fence decodes
		// it by the old names), or met by the new provider as any call.
		if (at === "ungranted" ? !fits(thrown("forbidden"), got) && !fits(after, got) : !fits(want, got))
			return {
				category: "parked call",
				message: `${held.label} ${member}() made while the provider reloaded (${at}, then ${held.view.status}): expected ${JSON.stringify(want)}, saw ${JSON.stringify(got)}`,
			};
	}
	return undefined;
}

/**
 * How a call meets its reference: failed (rejected at once), without the method's grant (refused, or met by the new
 * provider), or waiting at the gate or parked (it runs on the new provider).
 */
type CalledAt = "failed" | "ungranted" | "runs";

function calledAt(ref: DynRef, ungranted: boolean): CalledAt {
	const { kind } = ref.state.value;
	if (kind === "failed" || kind === "ended") return "failed";
	return ungranted ? "ungranted" : "runs";
}

/** A live consumer's method call that reaches the provider's code (a value expected), to keep the old attempt busy. */
export function findBlocker(state: Run, before: World, x: string) {
	const { spec } = state;
	for (const held of state.consumers.values()) {
		if (held.view.status !== "live") continue;
		for (const [member, shape] of membersAt(spec, held.version)) {
			const handle = methodHandle(spec, held, member);
			if (handle === undefined) continue;
			const want = expectedCall(spec, before, held, held.view, member, x);
			if (want.kind === "value") return { held, member, shape, handle, want };
		}
	}
	return undefined;
}

/** `member` of `held` when it is a method the reference shows or showed before. */
export function methodHandle(spec: Case, held: Held, member: string) {
	if (poolOf(spec, member).kind !== "method") return undefined;
	return (held.ref[member] ?? held.handles.get(member)) as
		| ((args: unknown, context: typeof ctx) => Promise<unknown>)
		| undefined;
}

/** A link from `client` to `server`, the server's side acting as the owner. */
export function connect(server: Host<TestPrincipal>, client: Host<TestPrincipal>) {
	const [serverEnd, clientEnd] = memoryLinkPair();
	server.accept(serverEnd, { principal: { kind: "owner" }, codec: testCodec() }, ctx);
	client.connect(clientEnd, { principal: { kind: "server" }, codec: testCodec() }, ctx);
	return clientEnd;
}

export function followed(label: string, ref: DynRef): Followed {
	return { label, ref, watched: undefined, frames: [], read: undefined, violations: [] };
}
