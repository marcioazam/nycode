// Plugin contracts, sources, rollout helpers and component factories shared by the plugin tests of this directory.

import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { hostKind, int, local, method, remote, str } from "../../../../src/contracts/index.ts";
import type { ReloadReport } from "../../../../src/host/index.ts";
import { createPlugins, type Plugins, type RolloutHost, type RolloutStep } from "../../../../src/node/plugins/index.ts";
import { jsLiteral } from "../../js-literal.ts";
import { HOST_PACKAGES, kindsOf, settleFileEvents, writePlugin } from "../support.ts";

/** The fixtures' contracts, as the `contracts` fixture declares them. */
export const Worker = hostKind("test.worker");
export const Notes = remote("test.notes", {
	version: 1,
	params: {},
	hostAddress: () => Worker(),
	state: { label: str(), count: int() },
	methods: { add: method(undefined, int()) },
});
export const Index = local("test.index", { version: 1, params: {}, members: { label: str() } });
export const Item = local("test.item", { version: 1, params: {}, members: { label: str() } });

/** A plugin `dir` named `@test/<dir>` serving `Item` labelled `label` from its worker facet. */
export async function itemPlugin(root: string, dir: string, label: string): Promise<void> {
	await writePlugin(root, dir, `@test/${dir}`, { "worker.ts": itemSource(dir, label) });
}

/** The worker facet of `itemPlugin`'s plugin `dir`. */
export function itemSource(dir: string, label: string): string {
	return [
		'import { constant, defineFacet, local, str } from "@nycode/chord";',
		`const Item = local("test.${dir}", { version: 1, params: {}, members: { label: str() } });`,
		`export default defineFacet((host) => host.serve(Item, () => ({ label: constant(${jsLiteral(label)}) })));`,
	].join("\n");
}

/** The report of an in-process step's one host. */
export function reportOf(hosts: readonly RolloutHost[]): ReloadReport {
	const [entry] = hosts;
	if (entry === undefined || entry.kind !== "reloaded") throw new Error("no report");
	return entry.report;
}

/** The component over `root`, its reports collected. */
export async function component(root: string): Promise<{ plugins: Plugins; reported: unknown[] }> {
	await settleFileEvents();
	const reported: unknown[] = [];
	const plugins = createPlugins(
		{
			roots: [root],
			kinds: kindsOf(HOST_PACKAGES),
			onError: (e) => reported.push(e),
		},
		context,
	);
	await settleFileEvents();
	return { plugins, reported };
}

/** The failures of a report as plugin names. */
export const failedNames = (report: { readonly failed: readonly { readonly plugin: string }[] }) =>
	report.failed.map(({ plugin }) => plugin);

/** The component over `root`, and what `@a/reader`'s current worker script shows (its value or its errors). */
export async function readerComponent(root: string) {
	const { plugins } = await component(root);
	const shows = () => {
		const built = plugins.current("worker")?.find(({ plugin }) => plugin.name === "@a/reader")?.built;
		if (built === undefined) return undefined;
		return built.kind === "script" ? /"(VALUE_\w+)"/.exec(built.source)?.[1] : built.errors.join("; ");
	};
	return { plugins, shows };
}

/** The `VALUE_*` that plugin `@b/reader`'s current script of `kind` shows, `undefined` without a script. */
export function showsOf(plugins: Plugins, kind: string): string | undefined {
	const built = plugins.current(kind)?.find(({ plugin }) => plugin.name === "@b/reader")?.built;
	return built?.kind === "script" ? /"(VALUE_\w+)"/.exec(built.source)?.[1] : undefined;
}

/** A server and a worker step with no hosts, and the facets each was given, step after step. */
export function recordingSteps(): { readonly steps: RolloutStep[]; readonly shipped: string[][] } {
	const shipped: string[][] = [];
	const steps: RolloutStep[] = ["server", "worker"].map((kind) => ({
		name: kind,
		kinds: [kind],
		reload: async (built) => {
			shipped.push(built.facets.map(({ facet }) => facet));
			return { hosts: [] };
		},
	}));
	return { steps, shipped };
}

/** A step of `worker` facets with no running hosts. */
export const noHosts: RolloutStep = { name: "workers", kinds: ["worker"], reload: async () => ({ hosts: [] }) };

/** Whether plugin `name`'s current worker script shows `label`. */
export const shows = (plugins: Plugins, name: string, label: string) => {
	const built = plugins.current("worker")!.find(({ plugin }) => plugin.name === name)!.built;
	return built.kind === "script" && built.source.includes(JSON.stringify(label));
};

/** A step of `web` facets with no running hosts. */
export const noPages: RolloutStep = { name: "web", kinds: ["web"], reload: async () => ({ hosts: [] }) };

/** The current web script of the one plugin. */
export const webOf = async (plugins: Plugins) => {
	const built = (await plugins.scripts("web", context))[0]!.built;
	return built.kind === "script" ? built.source : built.errors.join("; ");
};
