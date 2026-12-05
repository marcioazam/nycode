// The grantable model's checks after each step: each reference against the model, state identity and
// notification, keyed and pinned readers, objects' lives and unbound waits, and the calls' outcomes (split from
// `runner.ts` for the 800-line limit).

import { BACKGROUND_CONTEXT as ctx } from "../../../src/context/index.ts";
import type { EventMember } from "../../../src/contracts/index.ts";
import type { MessageData } from "../../../src/data/index.ts";
import type { RefState } from "../../../src/host/index.ts";
import type { JsonValue } from "../../../src/json.ts";
import type { WatchHandle } from "../../../src/watch.ts";
import { type Case, encode, KEYS, keyedMembersAt, membersAt, poolOf } from "./case.ts";
import {
	ABSENT,
	expectedCall,
	expectedEvents,
	keyedBinding,
	type MemberView,
	type Outcome,
	objectLives,
	PRESENT,
	type Status,
	thrown,
	type View,
	type World,
} from "./model.ts";

import {
	delay,
	everyFollowed,
	type Failure,
	type Followed,
	type Held,
	type KeyedHeld,
	type Run,
	SETTLE_MAX,
	SETTLE_MIN,
	unboundWaits,
} from "./run-state.ts";

/** A state as the checks compare it: its kind, cause, error code and message, details. */
export function stateKey(state: RefState): string {
	if (state.kind === "failed") {
		const { kind, error } = state.cause;
		return `failed ${kind} ${error.code} ${error.message} ${JSON.stringify(error.details ?? null)}`;
	}
	return state.kind === "ended" ? `ended ${state.error.message}` : state.kind;
}

/**
 * Follows a reference's state watch: its last value (the getter must agree once settled) and this step's frames, of
 * which no two in a row are equal (a change is one notification, §7). `check` sees each value while it is current.
 */
export function watchState(held: Followed, check: (state: RefState) => void): void {
	void held.ref.state.watch(ctx).then((watch) =>
		watch.start(async (call) => {
			if (call.kind !== "value") return;
			const key = stateKey(call.value);
			if (held.frames.at(-1) === key) held.violations.push(`two equal state frames in a row: ${key}`);
			held.frames.push(key);
			held.watched = call.value;
			if (stateKey(held.ref.state.value) === key) check(call.value);
		}),
	);
}

/**
 * The grant on every state the reference reports: live, a grantable member is there exactly when `granted` has it and
 * a granted state member reads (slice 15 §1.4, §7 test 8: `granted` and the members change in one batch); loading or
 * failed (not denied), `granted` is the last live binding's, empty before the first and after a denial (§1.4: a
 * rebind, a replacement loading, a link drop keep it).
 */
export function grantInvariant(spec: Case, held: Held, state: RefState): void {
	const granted = [...held.ref.granted].sort();
	if (state.kind === "failed" && state.cause.kind === "denied") held.lastGranted = [];
	if (state.kind === "loading" || (state.kind === "failed" && state.cause.kind !== "denied")) {
		if (granted.join() !== held.lastGranted.join())
			held.violations.push(`${state.kind} with granted [${granted}], its last binding's [${held.lastGranted}]`);
	}
	if (state.kind !== "live") return;
	held.lastGranted = granted;
	for (const [member] of membersAt(spec, held.version)) {
		const { kind, grantable: marked } = poolOf(spec, member);
		if (!marked) continue;
		const there = held.ref[member] !== undefined;
		if (there !== held.ref.granted.has(member))
			held.violations.push(
				`live with granted [${[...held.ref.granted]}] and member ${member} ${there ? "there" : "missing"}`,
			);
		else if (there && kind === "state") {
			try {
				(held.ref[member] as { value: unknown }).value;
			} catch (error) {
				held.violations.push(`live, granted ${member}, its read throws ${codeOf(error)}`);
			}
		}
	}
}

/** Subscribes to every event member the reference shows that it has not subscribed to yet. */
export async function subscribe(spec: Case, held: Held): Promise<void> {
	for (const [member] of membersAt(spec, held.version)) {
		const handle = held.ref[member] as EventMember<JsonValue> | undefined;
		if (poolOf(spec, member).kind !== "event" || handle === undefined || held.subscribed.has(member)) continue;
		held.subscribed.add(member);
		await handle.on(({ value }) => held.received.push({ member, value }), ctx);
	}
}

/** Watches every key of every keyed member once the reference is live, kept from then on. */
export async function watchKeys(spec: Case, held: KeyedHeld): Promise<void> {
	if (held.ref.state.value.kind !== "live") return;
	for (const member of keyedMembersAt(spec, held.version)) {
		if (!member.startsWith("k")) continue;
		for (const key of KEYS) {
			if (held.watches.has(`${member}/${key}`)) continue;
			const keyedMember = held.ref[member] as {
				watch(key: string, context: typeof ctx): Promise<WatchHandle<JsonValue> | undefined>;
			};
			const watch = await keyedMember.watch(key, ctx);
			if (watch === undefined) return;
			watch.start(async () => {});
			held.watches.set(`${member}/${key}`, watch);
		}
	}
}

/** Waits until every check holds, and keeps holding; else the last mismatch. */
export async function settle(
	compare: () => Omit<Failure, "step"> | undefined,
): Promise<Omit<Failure, "step"> | undefined> {
	let stable = 0;
	let last: Omit<Failure, "step"> | undefined;
	for (let round = 0; round < SETTLE_MAX; round++) {
		if (round % 4 === 3) await delay(0);
		else await new Promise((resolve) => setImmediate(resolve));
		last = compare();
		stable = last === undefined ? stable + 1 : 0;
		if (stable >= 4 && round >= SETTLE_MIN) return undefined;
	}
	return last;
}

/** Every check of the settled world: each consumer against the model, the state invariants, objects and waits. */
export function compareAll(state: Run): Omit<Failure, "step"> | undefined {
	const { spec, world } = state;
	for (const held of everyFollowed(state)) {
		const found = stateChecks(held);
		if (found !== undefined) return found;
	}
	for (const held of state.consumers.values()) {
		const seen = observe(spec, held);
		const field = differs(held.view, seen);
		if (field !== undefined) {
			const mismatch =
				field === "status" ? `${held.view.status} shown ${seen.status}` : `${held.view.status}: ${field}`;
			return {
				category: `${mismatch} (${held.at})`,
				message: `${held.label} ${mismatch}:\n  expected ${JSON.stringify(held.view)}\n  saw      ${JSON.stringify(seen)}`,
			};
		}
		const events = expectedEvents(spec, world, held, held.view, state.emitted);
		const got = [...held.received].sort((a, b) => a.member.localeCompare(b.member));
		if (JSON.stringify(events) !== JSON.stringify(got))
			return {
				category: "event",
				message: `${held.label} events:\n  expected ${JSON.stringify(events)}\n  saw      ${JSON.stringify(got)}`,
			};
	}
	for (const held of state.keyedConsumers.values()) {
		const found = keyedCheck(spec, held);
		if (found !== undefined) return found;
	}
	return pinnedCheck(state) ?? objectsCheck(state) ?? waitsCheck(state);
}

/**
 * A reference's state checks: one object per read while nothing changes (a native watch and React's external store
 * compare by identity), the getter agreeing with the watch's last value, and the violations its watch found.
 */
export function stateChecks(held: Followed): Omit<Failure, "step"> | undefined {
	if (held.violations.length > 0) return { category: "invariant", message: `${held.label}: ${held.violations[0]}` };
	const state = held.ref.state.value;
	const key = stateKey(state);
	if (held.ref.state.value !== state)
		return { category: "state identity", message: `${held.label}: a new state object per read (${key})` };
	const before = held.read;
	held.read = { state, key };
	if (before !== undefined && before.key === key && before.state !== state)
		return { category: "state identity", message: `${held.label}: a new state object without a change (${key})` };
	if (held.watched !== undefined && stateKey(held.watched) !== key)
		return {
			category: "state notification",
			message: `${held.label}: reads ${key}, its watch's last value is ${stateKey(held.watched)}`,
		};
	return undefined;
}

/** A keyed consumer against the model: live while bound, else waiting; plain members and key watches as last bound. */
export function keyedCheck(spec: Case, held: KeyedHeld): Omit<Failure, "step"> | undefined {
	const state = held.ref.state.value;
	const status = state.kind === "failed" ? state.cause.kind : state.kind;
	const want = held.bound ? "live" : "waiting";
	const seen: Record<string, unknown> = { status };
	const expected: Record<string, unknown> = { status: want };
	for (const member of keyedMembersAt(spec, held.version)) {
		if (member.startsWith("k")) continue;
		const value = held.memory?.get(member);
		expected[member] = value === undefined ? "throws" : value;
		try {
			seen[member] = (held.ref[member] as { value: JsonValue }).value;
		} catch {
			seen[member] = "throws";
		}
	}
	for (const [key, watch] of held.watches) {
		expected[key] = held.memory?.get(key);
		seen[key] = watch.value;
	}
	if (JSON.stringify(seen) === JSON.stringify(expected)) return undefined;
	const field = Object.keys(expected).find((key) => JSON.stringify(seen[key]) !== JSON.stringify(expected[key]));
	return {
		category: `keyed ${field === "status" ? `${want} shown ${status}` : field?.includes("/") ? "watch" : "member"}`,
		message: `${held.label}:\n  expected ${JSON.stringify(expected)}\n  saw      ${JSON.stringify(seen)}`,
	};
}

/** The factory pin of key "a" at v1 reads its last bound value (a pin re-pins on each new instance, §7). */
export function pinnedCheck(state: Run): Omit<Failure, "step"> | undefined {
	const pinned = state.pinned;
	if (pinned === undefined || pinned.memory === undefined || pinned.ref.state.value.kind !== "live") return undefined;
	const n = (pinned.ref.n as { value: string }).value;
	if (n === pinned.memory) return undefined;
	return {
		category: "keyed pin",
		message: `a factory pin of "a" at v1 reads ${JSON.stringify(n)}, expected ${JSON.stringify(pinned.memory)}`,
	};
}

/** The provider's object for each principal lives exactly while the model says (`Probe`: its admission's request). */
export function objectsCheck(state: Run): Omit<Failure, "step"> | undefined {
	for (const who of ["server", "owner"] as const) {
		const lives = objectLives(state.spec, state.world, state.consumers.values(), who);
		const open = (state.shared.probes.get(who) ?? 0) > 0;
		if (lives !== open)
			return {
				category: lives ? "object ended" : "object lives",
				message: `the ${who} principal's provider object ${open ? "lives" : "ended"}; the model says it ${lives ? "lives" : "ended"}`,
			};
	}
	return undefined;
}

/**
 * Every reference waiting unbound is on its host's clock (reported `unbound_long` after 5 s): at least one wait per
 * same-host consumer and per version held over the link (references of one version share a hold).
 */
export function waitsCheck(state: Run): Omit<Failure, "step"> | undefined {
	const { spec, world } = state;
	let waiting = 0;
	const linkVersions = new Set<number>();
	for (const held of state.consumers.values()) {
		if (held.view.status !== "waiting") continue;
		if (held.at === "local") waiting++;
		else linkVersions.add(held.version);
	}
	for (const held of state.keyedConsumers.values()) if (!held.bound) waiting++;
	if (state.pinned !== undefined && keyedBinding(spec, world, 1) === undefined) waiting++;
	waiting += linkVersions.size;
	if (unboundWaits.size >= waiting) return undefined;
	return {
		category: "unbound clock",
		message: `${unboundWaits.size} requests on the unbound clock; the model has at least ${waiting} waiting unbound`,
	};
}

/** What a reference shows now, in the model's terms (an identity change of a member is a violation). */
export function observe(spec: Case, held: Held): View {
	const state = held.ref.state.value;
	const status = state.kind === "failed" ? state.cause.kind : state.kind;
	const members: Record<string, MemberView> = {};
	for (const [member] of membersAt(spec, held.version)) {
		const handle = held.ref[member];
		if (handle === undefined) {
			members[member] = ABSENT;
			continue;
		}
		const known = held.handles.get(member);
		if (known !== undefined && known !== handle)
			held.violations.push(`member ${member} is another object than before`);
		held.handles.set(member, handle);
		if (poolOf(spec, member).kind !== "state") members[member] = PRESENT;
		else {
			try {
				members[member] = { kind: "value", value: (handle as { value: JsonValue }).value };
			} catch (error) {
				members[member] = thrown(codeOf(error));
			}
		}
	}
	const view: View = { status: status as Status, granted: [...held.ref.granted].sort(), members };
	// A reference joining a live shared hold is live before its state watch starts.
	if (state.kind === "live") held.lastGranted = view.granted;
	if (state.kind === "failed" && state.cause.kind === "denied") {
		const error = state.cause.error;
		const details = error.details as { message?: MessageData } | undefined;
		return { ...view, denial: { reason: error.message, message: details?.message ?? null } };
	}
	return view;
}

/** The first field of `seen` that is not what `expected` says, by category; `*` matches any code. */
export function differs(expected: View, seen: View): string | undefined {
	if (expected.status !== seen.status) return "status";
	if (expected.granted.join() !== seen.granted.join()) return "granted";
	for (const [member, want] of Object.entries(expected.members)) {
		const got = seen.members[member];
		if (want.kind === "absent" || got?.kind === "absent") {
			if (want.kind !== got?.kind) return "member presence";
		} else if (want.kind === "present" || got?.kind === "present") {
			if (want.kind !== got?.kind) return "member kind";
		} else if (got === undefined || !fits(want, got)) return want.kind === "value" ? "member value" : "member read";
	}
	if (JSON.stringify(expected.denial) !== JSON.stringify(seen.denial)) return "denial";
	return undefined;
}

/** Calls every method of every settled consumer and compares with the model. */
export async function checkCalls(
	spec: Case,
	world: World,
	consumers: ReadonlyMap<number, Held>,
	step: number,
): Promise<string | undefined> {
	for (const held of consumers.values()) {
		if (held.view.status === "loading") continue;
		for (const [member, shape] of membersAt(spec, held.version)) {
			if (poolOf(spec, member).kind !== "method") continue;
			// A member the reference does not show is called through the handle it showed before, if any.
			const handle = (held.ref[member] ?? held.handles.get(member)) as
				| ((args: unknown, context: typeof ctx) => Promise<unknown>)
				| undefined;
			if (handle === undefined) continue;
			const x = `x${step}`;
			const want = expectedCall(spec, world, held, held.view, member, x);
			const got = await callResult(handle(encode(shape.a, x), ctx));
			if (!fits(want, got))
				return `c${held.id} (v${held.version} ${held.at}, ${held.view.status}, granted [${held.view.granted}]) ${member}(): expected ${JSON.stringify(want)}, saw ${JSON.stringify(got)}`;
		}
	}
	return undefined;
}

/** Whether `got` is what the model's `want` says: an equal value, or a throw with its code (`*`: any). */
export function fits(want: Outcome, got: Outcome): boolean {
	if (want.kind === "value") return got.kind === "value" && JSON.stringify(got.value) === JSON.stringify(want.value);
	return got.kind === "throws" && (want.code === "*" || want.code === got.code);
}

export async function callResult(call: Promise<unknown>): Promise<Outcome> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<Outcome>((resolve) => {
		timer = setTimeout(() => resolve(thrown("(no answer in 2 s)")), 2000);
	});
	try {
		return await Promise.race([
			call.then((value): Outcome => ({ kind: "value", value: value as JsonValue })),
			timeout,
		]);
	} catch (error) {
		return thrown(codeOf(error));
	} finally {
		clearTimeout(timer);
	}
}

export function codeOf(error: unknown): string {
	return (error as { code?: string })?.code ?? String(error);
}
