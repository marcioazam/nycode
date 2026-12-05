// Principals, contracts, metadata plugin and child-process start helper shared by the app tests of this directory.

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { arr, local, method, obj, str } from "../../../../src/contracts/index.ts";
import type { UserPrincipal } from "../support.ts";

export const ada: UserPrincipal = { kind: "user", id: "u1" };

export const Echo = local("test.echo", { version: 1, params: {}, members: { text: str() } });

/** The meta plugin's server object (`META_PLUGIN`), declared again for the tests (contracts are data). */
export const MetaStore = local("test.meta-store", {
	version: 1,
	params: {},
	members: {
		set: method(obj({ id: str(), title: str(), label: str() })),
		get: method(str(), obj({ title: str(), labels: arr(str()) })),
	},
});

/** A plugin keeping data about projects on the server: a document and table rows keyed by the project's address. */
export const META_PLUGIN: Readonly<Record<string, string>> = {
	"server.ts": [
		'import { arr, defineFacet, defineDocument, defineTable, eq, host, hostKind, local, method, obj, query, str } from "@test/app/v1";',
		'const Project = hostKind("project", { id: str() });',
		'const Meta = defineDocument("test.meta", { schema: obj({ title: str() }), version: 1, initial: () => ({ title: "" }), keyed: Project, persist: true, checkpointWhen: () => false });',
		'const Labels = defineTable("test.labels", { version: 1, columns: { project: host(Project), label: str() }, key: ["project", "label"] });',
		'const MetaStore = local("test.meta-store", { version: 1, params: {}, members: { set: method(obj({ id: str(), title: str(), label: str() })), get: method(str(), obj({ title: str(), labels: arr(str()) })) } });',
		"export default defineFacet((h) => h.serve(MetaStore, (_params, self) => {",
		"	const meta = self.document(Meta);",
		"	const labels = self.table(Labels);",
		"	return {",
		"		set: async ({ id, title, label }, ctx) => { await self.tx(async (tx) => { (await tx.draft(meta, Project({ id }))).title = title; tx.put(labels, { project: Project({ id }), label }); }, ctx); return null; },",
		'		get: async (id, ctx) => ({ title: (await meta.get(Project({ id }), ctx))?.title ?? "", labels: (await labels.page(query(Labels).where((t) => eq(t.project, Project({ id }))), 10, ctx)).items.map((row) => row.label) }),',
		"	};",
		"}));",
	].join("\n"),
};

/**
 * Runs a start script in `dir` (a child Node process, the script its entry: what the kit scans): `head` at its top, a
 * server started with an empty plugins root (`started`, its reports in `errors`, `named()` the base files its marks name
 * by file name, `until(files)` waiting until they are `files`: comma-separated, `none` for none),
 * then `body`; what it printed, by line.
 */
export async function runStart(dir: string, head: readonly string[], body: readonly string[]): Promise<string[]> {
	await mkdir(join(dir, "plugins"));
	const app = fileURLToPath(new URL("../../../../src/node/app/index.ts", import.meta.url));
	const ctx = fileURLToPath(new URL("../../../../src/context/index.ts", import.meta.url));
	await writeFile(
		join(dir, "start.ts"),
		[
			`import { closeSync, constants, openSync, readdirSync, readlinkSync, unlinkSync, writeSync } from "node:fs";`,
			`import { writeFile } from "node:fs/promises";`,
			`import { basename } from "node:path";`,
			`import { BACKGROUND_CONTEXT as context } from ${JSON.stringify(ctx)};`,
			`import { startServer } from ${JSON.stringify(app)};`,
			...head,
			"const errors: { kind: string }[] = [];",
			'const named = () => started.plugins.state.value.base.map((path) => basename(path)).join(",") || "none";',
			"const until = async (files: string) => { while (named() !== files) await new Promise((resolve) => setTimeout(resolve, 20)); };",
			"const started = await startServer({",
			`\tname: "chord-test", dataDir: ${JSON.stringify(join(dir, "data"))}, root: ${JSON.stringify(join(dir, "plugins"))},`,
			'\tapi: { name: "@test/app", versions: ["v1"], modules: { "@test/app/v1": {} } }, kinds: { server: { platform: "node" } },',
			'\tprincipal: { server: { kind: "server" }, owner: { kind: "owner" } }, onError: (error) => errors.push(error),',
			"}, context);",
			...body,
			"await started.close(context);",
		].join("\n"),
	);
	const { stdout } = await promisify(execFile)(
		process.execPath,
		["--conditions=source", "--experimental-strip-types", "--no-warnings", join(dir, "start.ts")],
		{ timeout: 30_000 },
	);
	return stdout.trim().split("\n");
}
