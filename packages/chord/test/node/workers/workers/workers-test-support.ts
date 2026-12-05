// Worker helpers, servers, plugins and lock module path shared by the worker tests of this directory.

import { fileURLToPath } from "node:url";
import type { InMemoryTelemetryContext } from "@nycode/telemetry";
import { vi } from "vitest";
import { arr, local, method, obj, remote, str } from "../../../../src/contracts/index.ts";
import { isChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { defineFacet } from "../../../../src/host/index.ts";
import type { RolloutHost } from "../../../../src/node/plugins/index.ts";
import { Reports, type WorkerBehaviour } from "../../fixtures/workers/control.ts";
import { context, type Fleet, Session, type TestPrincipal } from "../support.ts";

/** A step's hosts as `[host, what]`. */
export function listed(hosts: readonly RolloutHost[]) {
	return hosts.map((entry) => [
		entry.host,
		entry.kind === "reloaded"
			? entry.report.plugins
			: entry.kind === "stopped"
				? "stopped"
				: (entry.error as Error).message,
	]);
}

/** The process lock module, for a process that takes a lock and is killed holding it. */
export const LOCK_MODULE = fileURLToPath(new URL("../../../../src/node/workers/coordination/lock.ts", import.meta.url));

/** The state entry of `id`. */
export const stateOf = (state: unknown, id: string) =>
	(state as Record<string, { status: string; pid?: number; incarnation?: string; error?: { message: string } }>)[
		`session|${id}`
	];

/**
 * A worker `start` whose first call tells `entered`, waits until `open()` and starts its child with `first`; later starts
 * are plain.
 */
export function gatedStart(first: WorkerBehaviour = {}) {
	const entered = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	let gated = true;
	const start = async (): Promise<WorkerBehaviour> => {
		if (!gated) return {};
		gated = false;
		entered.resolve();
		await gate.promise;
		return first;
	};
	return { start, entered: entered.promise, open: () => gate.resolve() };
}

/** The outcomes of the server's `chord.resolve` spans, in the order they ended. */
export function resolveOutcomes(telemetry: InMemoryTelemetryContext): unknown[] {
	return telemetry
		.getSpans()
		.filter(({ name }) => name === "chord.resolve")
		.map(({ attributes }) => attributes.outcome);
}

/** Holds the timers of `ms` (the test fires one with `held()`); the others run. `restore` ends it. */
export function holdTimer(ms: number) {
	const original = globalThis.setTimeout;
	let held: (() => void) | undefined;
	const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
		fn: () => void,
		delay?: number,
		...args: unknown[]
	) => {
		if (delay !== ms) return original(fn, delay, ...args);
		held = fn;
		return original(() => {}, 60_000);
	}) as typeof setTimeout);
	return { held: () => held, restore: () => spy.mockRestore() };
}

/** The server's journal of its workers' reports. */
export const Journal = local("test.journal", {
	version: 1,
	params: {},
	members: { lines: arr(str()), append: method(str()) },
});

export const LINES = { schema: obj({ lines: arr(str()) }), version: 1, initial: () => ({ lines: [] }) } as const;

export const Lines = defineDocument("lines", LINES);

export const StoredLines = defineDocument("lines", { ...LINES, persist: true, checkpointWhen: () => false });

/**
 * A server facet serving `Reports` into `Journal` (persisted when `persist`): a report is `received` (with what
 * `seen` says of its call), waits for `before`, then appends its text in a transaction under its call's `ctx`;
 * `outcomes` gets how that ended.
 */
export function reporting(
	log: { readonly received: string[]; readonly outcomes: string[] },
	options: {
		readonly persist?: boolean;
		readonly before?: Promise<void>;
		readonly seen?: (incarnation: string) => string;
	} = {},
) {
	return defineFacet<TestPrincipal>((facet) => {
		facet.serve(Journal, (_, self) => {
			const lines = self.document(options.persist === true ? StoredLines : Lines);
			return {
				lines: self.derive([lines], ([value]) => value.lines),
				append: async (text, ctx) => {
					await lines.change((draft) => void draft.lines.push(text), ctx);
					return null;
				},
			};
		});
		facet.serve(Reports, (_params, _principal, self) => {
			const journal = self.get(Journal, {});
			return {
				report: async (text, ctx) => {
					log.received.push(options.seen === undefined ? text : `${text} ${options.seen(ctx.incarnation)}`);
					await options.before;
					await journal.append(text, ctx).then(
						() => log.outcomes.push(`${text} committed`),
						(error: unknown) => log.outcomes.push(`${text} ${isChordError(error) ? error.code : "threw"}`),
					);
					return null;
				},
			};
		});
	});
}

/** Whether process `pid` lives. */
export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** A third object the workers serve at a session: `test.extra`. */
export const Extra = remote("test.extra", {
	version: 1,
	params: { id: str() },
	hostAddress: ({ id }) => Session({ id }),
	state: { label: str() },
});

/** A worker plugin `@test/extra` serving `Extra`. */
export const EXTRA = {
	"worker.ts": [
		'import { constant, defineFacet, hostKind, remote, str } from "@nycode/chord";',
		'const Session = hostKind("session", { id: str() });',
		'const Extra = remote("test.extra", { version: 1, params: { id: str() }, hostAddress: ({ id }) => Session({ id }), state: { label: str() } });',
		'export default defineFacet((host) => host.serve(Extra, () => ({ label: constant("extra") })));',
	].join("\n"),
};

/** A worker plugin `@test/broken` whose facet's setup throws: its host leaves it out. */
export const BROKEN = {
	"worker.ts": [
		'import { defineFacet } from "@nycode/chord";',
		'export default defineFacet(() => { throw new Error("setup failed"); });',
	].join("\n"),
};

/** The hosts a rollout of `plugins`' changes (an apply of the workers step) listed, each with its kind. */
export async function applied(plugins: Fleet["plugins"], workers: Fleet["workers"]): Promise<[string, string][]> {
	const result = await plugins.apply([workers.step("workers")], context);
	return result.steps[0]!.hosts.map((host) => [host.host, host.kind]);
}

/** The plugins that failed in a rollout's one entry, or its kind when it is no report. */
export function failedIn(hosts: readonly RolloutHost[]): unknown {
	const [entry] = hosts;
	return entry?.kind === "reloaded" ? entry.report.failed.map(({ plugin }) => plugin) : entry?.kind;
}

// ERNDL-1296 (ERNDL-1196, D110): the component guessed what a worker ran from the set its start or its last reload
// without failures carried (`shipped`); a worker now says what it runs (`PluginRuntime.runs`) with `ready`, `reloaded`
// and `reload_failed`, and each rollout decides at the worker's turn.
