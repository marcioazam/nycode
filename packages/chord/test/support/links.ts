// Linked hosts, raw peers, codecs, wire indexes, relays, raw workers and the notes types the link tests hold, shared by chord's protocol tests.

import type { InMemoryTelemetryContext, TelemetryContext } from "@nycode/telemetry";
import { beforeAll, describe } from "vitest";
import { BACKGROUND_CONTEXT, type Context } from "../../src/context/index.ts";
import {
	type Address,
	arr,
	bytes,
	type Contract,
	int,
	local,
	method,
	obj,
	remote,
	str,
} from "../../src/contracts/index.ts";
import {
	contractData,
	currentVersion,
	grantedMembers,
	grantIndexes,
	memberOrder,
	type TickData,
} from "../../src/contracts/internal.ts";
import { ChordError, type MessageData, PluginError, type Principal } from "../../src/data/index.ts";
import { PROTOCOL_VERSION } from "../../src/data/internal.ts";
import { defineDocument } from "../../src/documents/index.ts";
import {
	allow,
	type Ctx,
	createHost,
	defineFacet,
	type FacetHost,
	type Host,
	type HostError,
	type RefState,
	type RouteHandle,
	type RouteOptions,
} from "../../src/host/index.ts";
import type { JsonValue } from "../../src/json.ts";
import { type Compression, type Link, memoryLinkPair, type PartLimits } from "../../src/link/index.ts";
import {
	binaryCodec,
	type Codec,
	checkMessage,
	jsonPart,
	type Message,
	openPart,
	type Part,
	parsePart,
	textCodec,
} from "../../src/link/internal.ts";
import { nodeCompression } from "../../src/node/compression.ts";
import { constant } from "../../src/state/index.ts";
import type { NativeWatchHandle } from "../../src/watch.ts";
import { Server, Session, type TestPrincipal } from "./hosts.ts";
import { flushed } from "./observation.ts";

/**
 * A server (principal `server`, loaded with one facet whose setup is `setup`) and a client connected to it, the
 * client's link stamped `child`; background errors collected per host.
 */
export async function linked(
	setup: (host: FacetHost<TestPrincipal>) => void,
	options: {
		readonly child?: TestPrincipal;
		readonly context?: Context;
		readonly telemetry?: InMemoryTelemetryContext;
		readonly readyTimeout?: number;
	} = {},
): Promise<{
	readonly server: Host<TestPrincipal>;
	readonly client: Host<TestPrincipal>;
	readonly errors: { readonly server: HostError[]; readonly client: HostError[] };
	readonly links: readonly [Link, Link];
}> {
	const context = options.context ?? BACKGROUND_CONTEXT;
	const errors = { server: [] as HostError[], client: [] as HostError[] };
	const { telemetry, readyTimeout } = options;
	const server = createHost<TestPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		...(telemetry === undefined ? {} : { telemetry }),
		...(readyTimeout === undefined ? {} : { readyTimeout }),
		onError: (error) => errors.server.push(error),
	});
	await server.load([{ name: "@test/app", facet: defineFacet<TestPrincipal>(setup) }], context);
	const client = createHost<TestPrincipal>({
		...(telemetry === undefined ? {} : { telemetry }),
		...(readyTimeout === undefined ? {} : { readyTimeout }),
		onError: (error) => errors.client.push(error),
	});
	await client.load([], context);
	const links = memoryLinkPair();
	server.accept(links[0], { principal: options.child ?? { kind: "owner" }, codec: testCodec() }, context);
	client.connect(links[1], { principal: { kind: "server" }, codec: testCodec() }, context);
	return { server, client, errors, links };
}

/** The incarnation a raw peer greets with. */
export const RAW_PEER = "00000000-0000-7000-8000-000000000000";

/**
 * A peer speaking the wire by hand, in the current test codec, at the other end of `link`: it sends `hello` (unless
 * `hello: false`, announcing `calls`, default 256), records what arrives, acks every `bound` and `state` with its origin
 * (unless `ack: false`: then `ack()` sends one), and sends what a test forges.
 */
export class RawPeer {
	readonly received: Message[] = [];
	closed = false;
	readonly codec: Codec;
	readonly #link: Link;
	#waiters: (() => void)[] = [];

	constructor(
		link: Link,
		options: {
			readonly hello?: boolean | undefined;
			/** The call window its `hello` announces: 256 by default, `null` for none (a trusted link's). */
			readonly calls?: number | null;
			readonly ack?: boolean | undefined;
			readonly codec?: Codec;
		} = {},
	) {
		this.#link = link;
		this.codec = options.codec ?? testCodec();
		link.onMessage((bytes) => {
			const message = checkMessage(this.codec.decode(bytes), BACKGROUND_CONTEXT);
			this.received.push(message);
			if (options.ack !== false && (message.kind === "bound" || message.kind === "state")) this.ack(message.origin);
			for (const wake of this.#waiters.splice(0)) wake();
		});
		link.onClose(() => {
			this.closed = true;
			for (const wake of this.#waiters.splice(0)) wake();
		});
		if (options.hello !== false) {
			const calls = options.calls === undefined ? 256 : options.calls;
			this.send({
				kind: "hello",
				protocol: PROTOCOL_VERSION,
				incarnation: RAW_PEER,
				...(calls === null ? {} : { calls }),
			});
		}
	}

	send(message: Message): void {
		this.#link.send(this.codec.encode(message));
	}

	/** Acknowledges one `bound` or `state` message of `origin` (none: the peer's own). */
	ack(origin?: number): void {
		this.send(origin === undefined ? { kind: "ack" } : { kind: "ack", origin });
	}

	close(): void {
		this.#link.close();
	}

	/** Sends a message as raw bytes. */
	sendBytes(message: Uint8Array): void {
		this.#link.send(message);
	}

	/** The first received message of `kind` not taken yet, waiting for it; throws if the link closes first. */
	async next<K extends Message["kind"]>(kind: K): Promise<Extract<Message, { kind: K }>> {
		for (;;) {
			const index = this.received.findIndex((message) => message.kind === kind);
			if (index >= 0) return this.received.splice(index, 1)[0] as Extract<Message, { kind: K }>;
			if (this.closed) throw new Error(`link closed before ${kind}`);
			await new Promise<void>((resolve) => this.#waiters.push(resolve));
		}
	}

	/** The kinds received and not taken, in order. */
	kinds(): string[] {
		return this.received.map(({ kind }) => kind);
	}
}

/**
 * Takes `bound` messages from `peer` until `count` holds are bound (the holds of an origin that bind in one turn share
 * one): their ids, in the order they arrived.
 */
export async function boundHolds(peer: RawPeer, count: number): Promise<number[]> {
	const ids: number[] = [];
	while (ids.length < count) for (const { hold } of (await peer.next("bound")).holds) ids.push(hold);
	return ids;
}

/** A part's value as its owner reads it: opened (inflated when deflated) without limits, and parsed. */
export function partValue(part: Part): unknown {
	const unlimited = { part: Number.POSITIVE_INFINITY, decoded: Number.POSITIVE_INFINITY };
	return parsePart(openPart(part, unlimited, nodeCompression, BACKGROUND_CONTEXT));
}

/** The codecs every protocol test runs with. */
export const CODECS: readonly Codec[] = [binaryCodec, textCodec];

let currentCodec: Codec = binaryCodec;

/** The codec of the protocol test running now (`forEachCodec`); links in tests use it at both ends. */
export function testCodec(): Codec {
	return currentCodec;
}

/** Runs `suite` once per codec, as `binary codec` and `text codec`. */
export function forEachCodec(suite: () => void): void {
	for (const codec of CODECS) {
		describe(`${codec.name} codec`, () => {
			beforeAll(() => {
				currentCodec = codec;
			});
			suite();
		});
	}
}

/**
 * The granted set of `ticks` on `Type`'s current version (D149): the ticks with the ticks they give and the members
 * those give, as an admission makes it.
 */
export function grantedOf(Type: Contract, ticks: readonly string[]): ReadonlySet<string> {
	const granted = new Set<string>();
	for (const tick of ticks) {
		const { closure, members } = tickOf(Type, tick);
		for (const name of [...closure, ...members]) granted.add(name);
	}
	return granted;
}

/**
 * Counts the reads of each version's `version` field in `Type`'s history from now on (a cost guard: a lookup by version
 * reads the base's, never walks the history).
 */
export function countVersionReads(Type: Contract): { reads: number } {
	const counted = { reads: 0 };
	for (const data of contractData(Type).versions) {
		const { version } = data;
		Object.defineProperty(data, "version", {
			get: () => {
				counted.reads++;
				return version;
			},
		});
	}
	return counted;
}

/** Tick `name` of `Type`'s current version, as Chord holds it. */
export function tickOf(Type: Contract, name: string): TickData {
	return currentVersion(Type).ticks.find((tick) => tick.name === name)!;
}

/**
 * The wire's indexes of a remote contract's binding granted the ticks `ticks` (2b, slice 15 §1.4, D149): the granted
 * names', and its state members', methods' and event members' by name.
 */
export function wireNames(Type: Contract, ticks: readonly string[] = []) {
	const version = currentVersion(Type);
	const granted = grantedOf(Type, ticks);
	const names = memberOrder(grantedMembers(version, granted));
	const indexes = (list: readonly string[]) => Object.fromEntries(list.map((name, index) => [name, index]));
	return {
		granted: grantIndexes(Type, version.version, granted),
		state: indexes(names.state),
		methods: indexes(names.methods),
		events: indexes(names.events),
		/** A message's members by index as an object by name, their parts parsed. */
		named: (members: readonly { readonly member: number; readonly ops?: Part; readonly value?: Part }[]) =>
			Object.fromEntries(members.map(({ member, ops, value }) => [names.state[member], partValue((ops ?? value)!)])),
	};
}

/** A server host as in `linked` and a raw peer on a link it accepted as `child` (trusted when `trusted`), with `limits`. */
export async function rawLinked(
	setup: (host: FacetHost<TestPrincipal>) => void,
	options: {
		readonly child?: Principal;
		readonly hello?: boolean;
		readonly readyTimeout?: number;
		readonly limits?: PartLimits;
		readonly compression?: Compression;
		/** What the raw peer is to the host: a child (`accept`, the default) or its parent (`connect`). */
		readonly role?: "child" | "parent";
		readonly telemetry?: TelemetryContext;
		/** Whether the host trusts the raw peer's link (its messages are not checked; `call.old` is honoured). */
		readonly trusted?: boolean;
		/** The host's `callWindow`. */
		readonly callWindow?: number;
		/** The host's `eventWindow`. */
		readonly eventWindow?: number;
		/** Whether the raw peer acknowledges `bound` and `state` by itself (by default). */
		readonly ack?: boolean;
	} = {},
): Promise<{ readonly server: Host<TestPrincipal>; readonly peer: RawPeer; readonly errors: HostError[] }> {
	const errors: HostError[] = [];
	const server = createHost<TestPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		...(options.callWindow === undefined ? {} : { callWindow: options.callWindow }),
		...(options.eventWindow === undefined ? {} : { eventWindow: options.eventWindow }),
		...(options.readyTimeout === undefined ? {} : { readyTimeout: options.readyTimeout }),
		...(options.compression === undefined ? {} : { compression: options.compression }),
		...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
		onError: (error) => errors.push(error),
	});
	await server.load([{ name: "@test/app", facet: defineFacet<TestPrincipal>(setup) }], BACKGROUND_CONTEXT);
	const [a, b] = memoryLinkPair();
	const child = (options.child ?? { kind: "owner" }) as TestPrincipal;
	const link = {
		principal: child,
		codec: testCodec(),
		...(options.limits === undefined ? {} : { limits: options.limits }),
		...(options.trusted === undefined ? {} : { trusted: options.trusted }),
	};
	if (options.role === "parent") server.connect(a, link, BACKGROUND_CONTEXT);
	else server.accept(a, link, BACKGROUND_CONTEXT);
	return { server, peer: new RawPeer(b, { hello: options.hello, ack: options.ack }), errors };
}

/** A tick's label as a test declares it: the message `key` of the namespace `test`. */
export function tickLabel<const K extends string>(key: K): MessageData<"test", K> {
	return { namespace: "test", key, params: [] };
}

/** Waits until messages and closes in flight on memory links (one task per hop) have arrived. */
export async function transported(): Promise<void> {
	for (let hop = 0; hop < 6; hop++) await flushed();
}

/**
 * `Notes`' members and ticks: owners are granted the tick `editor`, which gives `add`, `fail` and `echo` (`serveNotes`);
 * guests read and wait.
 */
const NOTES_MEMBERS = {
	state: { notes: arr(obj({ text: str() })), count: int() },
	methods: {
		add: method(obj({ text: str() }), int()),
		fail: method(obj({ how: str() })),
		wait: method(),
		echo: method(obj({ data: bytes() }), bytes()),
	},
	ticks: { editor: { gives: ["add", "fail", "echo"] } },
} as const;

/** What `serveNotes` grants an owner: the tick `editor`. */
export const NOTES_EDITOR: "editor"[] = ["editor"];

/** The members `NOTES_EDITOR` gives. */
export const NOTES_EDITS: ("add" | "echo" | "fail")[] = ["add", "echo", "fail"];

/** An owner's `granted` on `Notes`, sorted: the tick and the members it gives. */
export const NOTES_GRANTED = ["add", "echo", "editor", "fail"];

/** The names a reference was granted, sorted (slice 15 §1.4). */
export function grantOf(ref: { readonly granted: ReadonlySet<string> }): string[] {
	return [...ref.granted].sort();
}

/** Asserts that `ref` was granted `names`: its members of those names are then there (slice 15 §1.4). */
export function assertGranted<R extends { readonly granted: ReadonlySet<string> }, const K extends keyof R & string>(
	ref: R,
	names: readonly K[],
): asserts ref is R & { readonly [N in K]-?: NonNullable<R[N]> } {
	const missing = names.filter((name) => !ref.granted.has(name));
	if (missing.length > 0) throw new Error(`not granted: ${missing.join(", ")} (granted: ${grantOf(ref).join(", ")})`);
}

/** The remote type of the link tests: notes per session; owners may edit them, guests only read. */
export const Notes = remote("app.notes", {
	version: 1,
	params: { session: str() },
	hostAddress: () => Server(),
	...NOTES_MEMBERS,
});

/** `Notes` placed on the session's worker: the relay tests' type. */
export const PlacedNotes = remote("app.placed-notes", {
	version: 1,
	params: { session: str() },
	hostAddress: ({ session }) => Session({ id: session }),
	...NOTES_MEMBERS,
});

const NotesDoc = defineDocument("notes", {
	schema: obj({ list: arr(obj({ text: str() })) }),
	version: 1,
	initial: () => ({ list: [] }),
});

/** The shared store behind `Notes` (§6): the notes of a session, once, whoever views them. */
export const NoteStore = local("app.note-store", {
	version: 1,
	params: { session: str() },
	members: { list: arr(obj({ text: str() })), add: method(obj({ text: str() }), int()) },
});

/** What `serveNotes` records: the handlers' contexts of `wait` calls, and every factory run of `Notes`. */
export type NotesProbe = { readonly waits: Ctx<TestPrincipal>[]; readonly factories: string[] };

/**
 * Serves `NoteStore` and `Notes` over it: `notes` and `count` are derives over the store's list; guests are granted
 * nothing (they read and wait), everyone else `NOTES_EDITOR`. `wait` resolves when its context is aborted; `fail` throws
 * a ChordError (`chord`), a PluginError (`plugin`) or a plain Error.
 */
export function serveNotes(
	host: FacetHost<TestPrincipal>,
	Type: typeof Notes | typeof PlacedNotes = Notes,
): NotesProbe {
	const probe: NotesProbe = { waits: [], factories: [] };
	host.serve(NoteStore, (_, self) => {
		const doc = self.document(NotesDoc);
		return {
			list: self.derive([doc], ([d]) => d.list),
			add: async ({ text }, ctx) => {
				await doc.change((draft) => void draft.list.push({ text }), ctx);
				return doc.value.list.length;
			},
		};
	});
	// The two types differ in their name and host address only.
	host.serve(
		Type as typeof Notes,
		({ session }, principal, _admitted, self) => {
			probe.factories.push(`${session} ${principal.kind}`);
			const store = self.get(NoteStore, { session });
			const notes = self.derive([store.list], ([list]) => list);
			const count = self.derive([store.list], ([list]) => list.length);
			const wait = async (ctx: Ctx<TestPrincipal>) => {
				probe.waits.push(ctx);
				await new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve));
				return null;
			};
			return {
				notes,
				count,
				wait,
				add: async (args, ctx) => store.add(args, ctx),
				fail: async ({ how }) => {
					if (how === "chord") throw new ChordError({ code: "forbidden", message: "not yours" });
					if (how === "plugin") throw new PluginError("quota", "too many", { limit: 1 });
					throw new Error("plain");
				},
				echo: async ({ data }) => data,
			};
		},
		{ admit: (_params, principal) => constant(allow({ granted: principal.kind === "guest" ? [] : NOTES_EDITOR })) },
	);
	return probe;
}

/** A client connected to a raw peer playing the provider (the link's limits `limits`), after the handshake. */
export async function rawProvider(
	options: {
		readonly readyTimeout?: number;
		readonly limits?: PartLimits;
		readonly compression?: Compression;
		readonly telemetry?: TelemetryContext;
	} = {},
) {
	const errors: HostError[] = [];
	const client = createHost<TestPrincipal>({
		...(options.readyTimeout === undefined ? {} : { readyTimeout: options.readyTimeout }),
		...(options.compression === undefined ? {} : { compression: options.compression }),
		...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
		onError: (error) => errors.push(error),
	});
	await client.load([], BACKGROUND_CONTEXT);
	const peer = await rawParent(client, options.limits);
	return { client, peer, errors };
}

/**
 * Connects `host` to a new raw peer playing its parent (a first link, or the next after a drop), the link's limits
 * `limits`, after the handshake.
 */
export async function rawParent(host: Host<TestPrincipal>, limits?: PartLimits): Promise<RawPeer> {
	const [a, b] = memoryLinkPair();
	host.connect(
		a,
		{ principal: { kind: "server" }, codec: testCodec(), ...(limits === undefined ? {} : { limits }) },
		BACKGROUND_CONTEXT,
	);
	const peer = new RawPeer(b);
	await peer.next("hello");
	return peer;
}

/** Starts a `ref.state` watch and collects the states it delivers, by kind (failed ones with their error's message). */
export function statesOf(watch: NativeWatchHandle<RefState>): string[] {
	const states: string[] = [];
	watch.start(async (call) => {
		if (call.kind !== "value") return;
		const state = call.value;
		states.push(state.kind === "failed" ? `failed: ${state.cause.error.message}` : state.kind);
	});
	return states;
}

/** The wire's indexes of `Notes` granted to an owner. */
export const EDITOR = wireNames(Notes, NOTES_EDITOR);

/** Answers the next hold with `bound`: granted `NOTES_EDITOR`, with `notes` and `count`. */
export async function bindNext(peer: RawPeer, notes: { text: string }[] = []) {
	const { hold } = await peer.next("hold");
	bindHold(peer, hold, notes);
	return hold;
}

/** Sends `bound` for `hold`: granted `NOTES_EDITOR`, with `notes` and `count`. */
export function bindHold(peer: RawPeer, hold: number, notes: { text: string }[] = []): void {
	const members = [
		{ member: EDITOR.state.notes!, value: jsonPart(notes) },
		{ member: EDITOR.state.count!, value: jsonPart(notes.length) },
	];
	peer.send({ kind: "bound", holds: [{ hold, granted: EDITOR.granted, members, failed: [] }] });
}

/** What a route's `resolve` returns in the relay tests. */
export type Resolved = {
	readonly link: Link;
	readonly principal: TestPrincipal;
	readonly trusted?: boolean;
	readonly codec?: Codec;
	readonly limits?: PartLimits;
	readonly refused?: () => void;
};

/** What `relayed` builds: the hosts, the links the server holds, the resolves it ran and the errors per host. */
export type Relayed = {
	readonly tab: Host<TestPrincipal>;
	readonly server: Host<TestPrincipal>;
	/** The server's route to `Session`'s addresses. */
	readonly route: RouteHandle<typeof Session>;
	/** The worker of each resolved session address, the latest one per key. */
	readonly workers: Map<string, Host<TestPrincipal>>;
	/** The server's end of each resolved route link, in order. */
	readonly routeLinks: Link[];
	/** The server's end of the tab's link. */
	readonly tabLink: Link;
	/** The address keys `resolve` ran for, in order. */
	readonly resolves: string[];
	readonly errors: { readonly tab: HostError[]; readonly server: HostError[]; readonly worker: HostError[] };
};

/**
 * Three hosts: a tab connected to a server, and a server routing `Session` to an in-process worker per address (made
 * by each `resolve`, connected before it loads, W6) that serves `PlacedNotes` and `Notes`'s store. The tab acts as
 * `tab` (owner by default); `authorize` admits everyone by default; route links are trusted when `trusted`.
 * `server` and `worker` add setups of their own; `resolve` wraps the default one (`worker()` makes the worker).
 */
export async function relayed(
	options: {
		readonly tab?: TestPrincipal;
		readonly authorize?: (principal: TestPrincipal, address: { readonly key: string }) => boolean;
		/** The route's admission (slice 14 §2.3). */
		readonly admit?: RouteOptions<TestPrincipal, typeof Session>["admit"];
		readonly trusted?: boolean;
		readonly codecs?: { readonly tab?: Codec; readonly route?: Codec };
		readonly server?: (host: FacetHost<TestPrincipal>) => void;
		readonly worker?: (host: FacetHost<TestPrincipal>) => void;
		readonly resolve?: (
			address: Address<typeof Session>,
			worker: () => Resolved,
			context: Context,
		) => Promise<Resolved>;
		readonly context?: Context;
		/** The server's and the workers' `revokedBy`. */
		readonly revokedBy?: (principal: TestPrincipal) => readonly JsonValue[];
		/** The server's `revokedBy` when it differs from the workers'. */
		readonly serverRevokedBy?: (principal: TestPrincipal) => readonly JsonValue[];
		/** The compressor of each host: tab, server, workers. */
		readonly compression?: {
			readonly tab?: Compression;
			readonly server?: Compression;
			readonly worker?: Compression;
		};
		/** The limits of the tab's link at the server. */
		readonly limits?: PartLimits;
		/** The workers' `callWindow` (announced on their route links unless `trusted`). */
		readonly workerCallWindow?: number;
		/** The telemetry adapter of each host: tab, server, workers. */
		readonly telemetry?: {
			readonly tab?: TelemetryContext;
			readonly server?: TelemetryContext;
			readonly worker?: TelemetryContext;
		};
	} = {},
): Promise<Relayed> {
	const context = options.context ?? BACKGROUND_CONTEXT;
	const errors = { tab: [] as HostError[], server: [] as HostError[], worker: [] as HostError[] };
	const workers = new Map<string, Host<TestPrincipal>>();
	const routeLinks: Link[] = [];
	const resolves: string[] = [];
	const { revokedBy, compression = {}, telemetry = {} } = options;
	const serverRevokedBy = options.serverRevokedBy ?? revokedBy;
	const server = createHost<TestPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		...(serverRevokedBy === undefined ? {} : { revokedBy: serverRevokedBy }),
		...(compression.server === undefined ? {} : { compression: compression.server }),
		...(telemetry.server === undefined ? {} : { telemetry: telemetry.server }),
		onError: (error) => errors.server.push(error),
	});
	const codec = options.codecs?.route ?? testCodec();
	const worker = (address: Address<typeof Session>): Resolved => {
		resolves.push(address.key);
		const [a, b] = memoryLinkPair();
		const principal = { kind: "worker", session: address.params.id } as const;
		const host = createHost<TestPrincipal>({
			address,
			principal,
			...(revokedBy === undefined ? {} : { revokedBy }),
			...(compression.worker === undefined ? {} : { compression: compression.worker }),
			...(telemetry.worker === undefined ? {} : { telemetry: telemetry.worker }),
			...(options.workerCallWindow === undefined ? {} : { callWindow: options.workerCallWindow }),
			onError: (error) => errors.worker.push(error),
		});
		host.connect(
			b,
			{
				principal: { kind: "server" },
				...(options.trusted === undefined ? {} : { trusted: options.trusted }),
				codec,
			},
			context,
		);
		const facet = defineFacet<TestPrincipal>((h) => {
			serveNotes(h, PlacedNotes);
			options.worker?.(h);
		});
		void host.load([{ name: "@test/worker", facet }], context);
		workers.set(address.key, host);
		routeLinks.push(a);
		return {
			link: a,
			principal,
			...(options.trusted === undefined ? {} : { trusted: options.trusted }),
			codec,
		};
	};
	const resolve = options.resolve ?? (async (_address, made) => made());
	const route = server.route(
		Session,
		{
			authorize: options.authorize ?? (() => true),
			resolve: (address, routing) => resolve(address, () => worker(address), routing),
			...(options.admit === undefined ? {} : { admit: options.admit }),
		},
		context,
	);
	await server.load(
		[{ name: "@test/server", facet: defineFacet<TestPrincipal>((h) => options.server?.(h)) }],
		context,
	);
	const tab = createHost<TestPrincipal>({
		...(compression.tab === undefined ? {} : { compression: compression.tab }),
		...(telemetry.tab === undefined ? {} : { telemetry: telemetry.tab }),
		onError: (error) => errors.tab.push(error),
	});
	await tab.load([], context);
	const [a, b] = memoryLinkPair();
	const tabCodec = options.codecs?.tab ?? testCodec();
	const accepted = {
		principal: options.tab ?? { kind: "owner" },
		codec: tabCodec,
		...(options.limits === undefined ? {} : { limits: options.limits }),
	} as const;
	server.accept(a, accepted, context);
	tab.connect(b, { principal: { kind: "server" }, codec: tabCodec }, context);
	return { tab, server, route, workers, routeLinks, tabLink: a, resolves, errors };
}

/**
 * A `resolve` for `relayed` whose workers are raw peers playing the provider, collected in `peers` in order; their
 * links trusted when `trusted`.
 */
export function rawWorkers(
	peers: RawPeer[],
	options: {
		readonly calls?: number | null;
		readonly ack?: boolean;
		readonly trusted?: boolean;
		readonly limits?: PartLimits;
	} = {},
): (address: Address<typeof Session>) => Promise<Resolved> {
	return async (address) => {
		const [a, b] = memoryLinkPair();
		peers.push(new RawPeer(b, options));
		const principal = { kind: "worker", session: address.params.id } as const;
		return {
			link: a,
			principal,
			codec: testCodec(),
			...(options.trusted === undefined ? {} : { trusted: options.trusted }),
			...(options.limits === undefined ? {} : { limits: options.limits }),
		};
	};
}

/** A host's incarnation, which its handshakes send. */
export function incarnationOf(host: Host<TestPrincipal>): string {
	// Every host is a `ChordHost`.
	return (host as unknown as { readonly incarnation: string }).incarnation;
}
