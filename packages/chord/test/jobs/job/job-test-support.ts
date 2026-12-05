// Tests of jobs in memory (§15): starts (args, dedupe, concurrency, `tx.start`, `outcome`, when `run` starts), runs
// (the ctx, the state document and its fence, throws and aborts), finishes (cleanup, retries, blocked, dropped),
// `running`, keep-alive, the object's end, cost guards and GC.
//
// Documents, jobs, contracts and helpers shared by the job tests of this directory.

import { arr, int, local, obj, str } from "../../../src/contracts/index.ts";
import { defineDocument, type SingletonHandle } from "../../../src/documents/index.ts";
import type { HostError, Self } from "../../../src/host/index.ts";
import { defineJob, type JobDefinition, type JobHandle, type JobImplementation } from "../../../src/jobs/index.ts";
import { loaded } from "../../support/hosts.ts";

export const Log = defineDocument("app.log", {
	schema: obj({ list: arr(str()) }),
	version: 1,
	initial: () => ({ list: [] }),
});

export const Progress = defineDocument("app.progress", {
	schema: obj({ output: str() }),
	version: 1,
	initial: () => ({ output: "" }),
});

/** A job without a state document. */
export const Echo = defineJob("app.echo", { version: 1, args: obj({ text: str() }), result: str() });

/** A job with a state document and one run at a time. */
export const Shell = defineJob("app.shell", {
	version: 1,
	args: obj({ command: str() }),
	result: obj({ exit: int() }),
	state: Progress,
	concurrency: 1,
});

/** The host-lifetime object of most tests: its log document, and the jobs the test declares. */
export const Store = local("app.store", { version: 1, params: {}, members: { log: obj({ list: arr(str()) }) } });

/** The same with params: it lives while referenced or running jobs. */
export const Item = local("app.item", {
	version: 1,
	params: { id: int() },
	members: { log: obj({ list: arr(str()) }) },
});

type Declared<A, R, S> = {
	readonly self: Self;
	readonly log: SingletonHandle<{ list: string[] }>;
	readonly job: JobHandle<A, R, S>;
	readonly errors: HostError[];
};

/** Loads a host serving `Store` with the job `definition`; `implement` gets the object's `self` and log. */
export async function declared<A, R, S>(
	definition: JobDefinition<A, R, S>,
	implement: (self: Self, log: SingletonHandle<{ list: string[] }>) => JobImplementation<A, R, S>,
	options: Parameters<typeof loaded>[1] = {},
): Promise<Declared<A, R, S> & { readonly host: Awaited<ReturnType<typeof loaded>>["host"] }> {
	let found: Omit<Declared<A, R, S>, "errors"> | undefined;
	const { host, errors } = await loaded(
		(h) =>
			h.serve(Store, (_, self) => {
				const log = self.document(Log);
				found = { self, log, job: self.job(definition, implement(self, log)) };
				return { log };
			}),
		options,
	);
	return { ...found!, errors, host };
}

/** Appends `entry` to the log in `tx`. */
export async function append(
	tx: Parameters<Parameters<Self["tx"]>[0]>[0],
	log: SingletonHandle<{ list: string[] }>,
	entry: string,
) {
	(await tx.draft(log)).list.push(entry);
}

/** A `run` that waits for `gate`, then returns `text`. */
export function gated(gate: Promise<void>) {
	return async ({ text }: { text: string }) => {
		await gate;
		return text;
	};
}

/** The reported job errors, as `kind id: message`. */
export function jobReports(errors: readonly HostError[]): string[] {
	return errors.flatMap((error) => {
		if (error.kind === "job_failed" || error.kind === "job_finish_failed") {
			return [`${error.kind}: ${(error.error as Error).message}`];
		}
		return error.kind === "job_dropped" ? [`${error.kind} ${error.job}`] : [];
	});
}
