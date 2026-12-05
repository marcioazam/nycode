// The match, ticker and desk types of chord's tests and the facets that serve them.

import type { InMemoryTelemetryContext } from "@nycode/telemetry";
import { BACKGROUND_CONTEXT } from "../../src/context/index.ts";
import {
	type EventSource,
	event,
	evolve,
	int,
	local,
	method,
	num,
	obj,
	remote,
	str,
} from "../../src/contracts/index.ts";
import { defineDocument } from "../../src/documents/index.ts";
import { allow, deny, type FacetHost, type Host, type Self } from "../../src/host/index.ts";
import { constant, type Writable } from "../../src/state/index.ts";
import { loaded, Server, type TestPrincipal } from "./hosts.ts";
import { linked, NoteStore } from "./links.ts";
import { until } from "./observation.ts";

/** An event's value in the tests: a paddle's position. */
export const Sample = obj({ y: num() });

export type Sample = { y: number };

/**
 * A server type with events (decision "Events: fire-and-forget members"): a player is granted two event members
 * (`ball`, `paddle`) and a method; a watcher (a guest) has the score only. The score is a derive over a writable, so a
 * test commits synchronously.
 */
export const Match = remote("app.match", {
	version: 1,
	params: { id: int() },
	hostAddress: () => Server(),
	state: { score: int() },
	events: { paddle: Sample, ball: Sample },
	methods: { bump: method() },
	ticks: { player: { gives: ["ball", "bump", "paddle"] } },
});

/** What `serveMatch` grants a player: the tick `player`. */
export const MATCH_PLAYER: "player"[] = ["player"];

/** The members `MATCH_PLAYER` gives. */
export const MATCH_PLAYS: ("ball" | "bump" | "paddle")[] = ["ball", "bump", "paddle"];

/** `Match` with the paddle's values carrying a sample time: an older consumer gets them mapped. */
export const MatchV2 = evolve(Match, (e) => e.event("paddle", obj({ y: num(), t: num() })));

/** What a test reaches of each match attempt: its paddle source, its score's writable and its `self`. */
export type MatchProbe = {
	readonly paddles: EventSource<Sample>[];
	readonly scores: Writable<number>[];
	readonly selves: Self[];
};

/** Serves `Match`; guests are granted nothing (the watchers), everyone else `MATCH_PLAYER`. */
export function serveMatch(h: FacetHost<TestPrincipal>, probe: MatchProbe): void {
	h.serve(
		Match,
		(_, _principal, _admitted, self) => {
			const paddle = self.events<Sample>();
			const ball = self.events<Sample>();
			const writable = self.writable(0);
			probe.paddles.push(paddle);
			probe.scores.push(writable);
			probe.selves.push(self);
			const score = self.derive([writable], ([s]) => s);
			return { score, paddle: () => paddle, ball: () => ball, bump: async () => null };
		},
		{ admit: (_params, principal) => constant(allow({ granted: principal.kind === "guest" ? [] : MATCH_PLAYER })) },
	);
}

/** Event tickers on one host (decision "Events: fire-and-forget members"). */
const TickerCounter = defineDocument("ticker-counter", {
	schema: obj({ n: int() }),
	version: 1,
	initial: () => ({ n: 0 }),
});

/** A host-lifetime ticker: an event member, a count, and a method emitting inside a transaction that fails. */
export const Ticker = local("app.ticker", {
	version: 1,
	params: {},
	members: { ticks: event(Sample), count: int(), failing: method(Sample) },
});

/** A ticker per name (lives while referenced): what a test makes and drops references to. */
export const NamedTicker = local("app.named-ticker", {
	version: 1,
	params: { name: str() },
	members: { ticks: event(Sample) },
});

/** Re-exposes the ticker's member (a view of it). */
export const TickerView = local("app.ticker-view", {
	version: 1,
	params: { name: str() },
	members: { ticks: event(Sample) },
});

/** What a test reaches of its objects: each attempt's sources and `self`. */
export type TickerProbe = {
	readonly sources: EventSource<Sample>[];
	readonly selves: Self[];
	readonly named: EventSource<Sample>[];
	readonly namedSelves: Self[];
};

/** Serves the ticker (its sources and selves recorded in `probe`), named tickers and their views. */
export function serveTickers(h: FacetHost, probe: TickerProbe): void {
	h.serve(Ticker, (_, self) => {
		const ticks = self.events<Sample>();
		const counter = self.document(TickerCounter);
		probe.sources.push(ticks);
		probe.selves.push(self);
		return {
			ticks,
			count: self.derive([counter], ([c]) => c.n),
			failing: async (value, ctx) => {
				await self.tx(async (tx) => {
					(await tx.draft(counter)).n++;
					ticks.emit(value);
					throw new Error("refused");
				}, ctx);
				return null;
			},
		};
	});
	h.serve(NamedTicker, (_, self) => {
		const ticks = self.events<Sample>();
		probe.named.push(ticks);
		probe.namedSelves.push(self);
		return { ticks };
	});
	h.serve(TickerView, ({ name }, self) => ({ ticks: self.get(NamedTicker, { name }).ticks }));
}

/** A loaded host serving the ticker, with its probe and the ticker's current source. */
export async function ticking(options: { readonly telemetry?: InMemoryTelemetryContext } = {}) {
	const probe: TickerProbe = { sources: [], selves: [], named: [], namedSelves: [] };
	const made = await loaded((h) => serveTickers(h, probe), options);
	const source = (): EventSource<Sample> => probe.sources.at(-1)!;
	return { ...made, probe, source };
}

/** A listener recording `y` of every event it gets, in `seen`. */
export function recorder(seen: unknown[], tag?: string) {
	return ({ value }: { readonly value: Sample }) => void seen.push(tag === undefined ? value.y : `${tag}${value.y}`);
}

/** Waits until `ref` is live. */
export function waitLive(ref: { readonly state: { readonly value: { readonly kind: string } } }): Promise<void> {
	return until(() => ref.state.value.kind === "live");
}

/** Adds a note to the session's store from the server itself; the reference it takes keeps the store. */
export async function addNote(server: Host<TestPrincipal>, session: string, text: string): Promise<void> {
	const store = await server.get(NoteStore, { session }, BACKGROUND_CONTEXT);
	await store.add({ text }, BACKGROUND_CONTEXT);
}

/** A desk its caller reads, or edits when granted `write` by its admitted mode (the UI bindings' tests). */
export const Desk = remote("test.desk", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { text: str() },
	methods: { write: method(str()) },
	ticks: { writer: { gives: ["write"] } },
});

/** The mode `Desk`'s admission reads. */
const DeskMode = local("test.desk.mode", { version: 1, params: {}, members: { mode: str(), set: method(str()) } });

/**
 * A server serving `Desk` and a client connected to it (`linked`), which is admitted as the desk's mode says: `reader`
 * at first; `admit(mode)` changes it (`none`: denied).
 */
export async function desk(): Promise<{
	readonly server: Host<TestPrincipal>;
	readonly client: Host<TestPrincipal>;
	admit(mode: "reader" | "editor" | "none"): Promise<void>;
}> {
	const { server, client } = await linked((h) => {
		h.serve(DeskMode, (_params, self) => {
			const mode = self.writable("reader");
			return {
				mode: self.derive([mode], ([value]) => value),
				set: async (next) => {
					mode.set(next);
					return null;
				},
			};
		});
		h.serve(
			Desk,
			(_params, _principal, _admitted, self) => {
				const text = self.writable("a desk");
				const shown = self.derive([text], ([value]) => value);
				const write = async (next: string) => {
					text.set(next);
					return null;
				};
				return { text: shown, write };
			},
			{
				admit: (_params, _principal, self) =>
					self.derive([self.get(DeskMode, {}).mode], ([mode]) =>
						mode === "reader"
							? allow({})
							: mode === "editor"
								? allow({ granted: ["writer"] })
								: deny("no access"),
					),
			},
		);
	});
	const mode = await server.get(DeskMode, {}, BACKGROUND_CONTEXT);
	return { server, client, admit: (next) => mode.set(next, BACKGROUND_CONTEXT).then(() => {}) };
}
