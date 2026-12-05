// The registry record's table and compose.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, local, method, obj } from "../../../src/contracts/index.ts";
import { defineDocument } from "../../../src/documents/index.ts";
import { defineRegistry, keyedEntries, type TableItem } from "../../../src/registries/index.ts";
import type { NativeWatchCall } from "../../../src/watch.ts";
import { loadedPlugins } from "../../support/hosts.ts";
import { delivered, metered } from "../../support/observation.ts";
import { kinds, listed, Names, Setter, setter } from "./record-test-support.ts";

describe("the table", () => {
	it("is sorted by plugin name, then type, a facet first: never load order", async () => {
		const { host } = await loadedPlugins({
			"@z/late": (_, self) => self.contribute(Names, "z"),
			"@a/early": (host, self) => {
				self.contribute(Names, "a");
				setter(Names, "store", String)(host);
			},
			"@m/provider": (host) => host.serve(Names, { compose: listed }),
		});
		const value = await host.registry(Names, context);
		expect(value.value).toEqual(["@a/early:=a", "@a/early:app.setter=store", "@z/late:=z"]);
		await host.close(context);
	});

	it("adapts an older contribution once per value; a newer one, or an older one without an adapter, is left out and reported once", async () => {
		const V3 = defineRegistry<string, readonly string[]>("app.versions", { version: 3 });
		const V2 = defineRegistry<{ old: string }, unknown>("app.versions", { version: 2 });
		const V1 = defineRegistry<string, unknown>("app.versions", { version: 1 });
		const V4 = defineRegistry<string, unknown>("app.versions", { version: 4 });
		const adapted: string[] = [];
		const { host, errors } = await loadedPlugins({
			"@app/provider": (host) =>
				host.serve(V3, {
					compose: listed,
					accepts: {
						2: {
							contribution: (old: { old: string }) => {
								adapted.push(old.old);
								return `adapted ${old.old}`;
							},
						},
					},
				}),
			"@app/one": (_, self) => self.contribute(V1, "one"),
			"@app/two": setter(V2, { old: "first" }, (n) => ({ old: `${n}` })),
			"@app/three": (_, self) => self.contribute(V3, "three"),
			"@app/four": (_, self) => self.contribute(V4, "four"),
		});
		const value = await host.registry(V3, context);
		expect(value.value).toEqual(["@app/three:=three", "@app/two:app.setter=adapted first"]);
		expect(errors).toEqual([
			{ kind: "contribution_refused", registry: "app.versions", plugin: "@app/four", version: 4 },
			{ kind: "contribution_refused", registry: "app.versions", plugin: "@app/one", version: 1 },
		]);
		const setters = await host.get(Setter, {}, context);
		await setters.set(5, context);
		expect(value.value).toEqual(["@app/three:=three", "@app/two:app.setter=adapted 5"]);
		// Each value adapted once, though the table was built again; no refusal reported twice.
		expect(adapted).toEqual(["first", "5"]);
		expect(kinds(errors)).toEqual(["contribution_refused", "contribution_refused"]);
		await host.close(context);
	});

	it("takes a contribution declared before its provider's setup into the first composition", async () => {
		let composed: readonly string[] | undefined;
		const { host } = await loadedPlugins({
			"@app/a": (_, self) => self.contribute(Names, "first"),
			"@app/provider": (host) =>
				host.serve(Names, {
					compose: (table) => {
						composed = listed(table);
						return composed;
					},
				}),
		});
		expect(composed).toEqual(["@app/a:=first"]);
		await host.close(context);
	});
});

describe("compose", () => {
	it("composes every served registry once at the end of load's setups, an empty table too, before any object activates", async () => {
		const { telemetry, counts } = await metered();
		const Other = defineRegistry<string, number>("app.other", { version: 1 });
		const Reader = local("app.reader", { version: 1, params: {}, members: { seen: int() } });
		let seen: readonly string[] | undefined;
		const { host } = await loadedPlugins(
			{
				"@app/provider": (host, self) => {
					host.serve(Names, { compose: listed });
					host.serve(Other, { compose: (table) => table.length });
					self.contribute(Names, "a");
					host.serve(Reader, (_, self) => {
						const names = self.registry(Names);
						self.open(
							async () => {
								seen = names.value;
							},
							() => {},
						);
						return { seen: self.derive([self.registry(Other)], ([n]) => n) };
					});
				},
			},
			{ telemetry },
		);
		expect(seen).toEqual(["@app/provider:=a"]);
		expect((await host.get(Reader, {}, context)).seen.value).toBe(0);
		expect(counts()["chord.registry.composes"]).toBe(2);
		await host.close(context);
	});

	it("is lazy: a change marks the table, a read composes it once; no compose for an unchanged table", async () => {
		const { telemetry, counts } = await metered();
		const Flags = defineRegistry<boolean, number>("app.flags", { version: 1 });
		const Doc = defineDocument("app.flag", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 1 }) });
		const Flagger = local("app.flagger", { version: 1, params: {}, members: { set: method(int()) } });
		const { host } = await loadedPlugins(
			{
				"@app/flags": (host) => {
					host.serve(Flags, { compose: (table) => table.filter(({ value }) => value).length });
					host.serve(Flagger, (_, self) => {
						const doc = self.document(Doc);
						self.contribute(
							Flags,
							self.derive([doc], ([d]) => d.n > 0),
						);
						return {
							set: async (n: number, ctx) => {
								await doc.change((d) => {
									d.n = n;
								}, ctx);
								return null;
							},
						};
					});
				},
			},
			{ telemetry },
		);
		const flags = await host.registry(Flags, context);
		const flagger = await host.get(Flagger, {}, context);
		expect(flags.value).toBe(1);
		const base = counts()["chord.registry.composes"]!;
		expect(flags.value).toBe(1);
		expect(counts()["chord.registry.composes"]).toBe(base);
		// The derive changes, its value does not: the table stays, nothing composes.
		await flagger.set(2, context);
		await flagger.set(3, context);
		expect(flags.value).toBe(1);
		expect(counts()["chord.registry.composes"]).toBe(base);
		// Nobody reads it: nothing composes until a read.
		await flagger.set(-1, context);
		await flagger.set(-2, context);
		expect(counts()["chord.registry.composes"]).toBe(base);
		expect(flags.value).toBe(0);
		expect(counts()["chord.registry.composes"]).toBe(base + 1);
		await host.close(context);
	});

	it("composes a watched registry in the batch of the commit that changed a contribution, once per batch", async () => {
		const { telemetry, counts } = await metered();
		const Doc = defineDocument("app.names", {
			schema: obj({ a: int(), b: int() }),
			version: 1,
			initial: () => ({ a: 0, b: 0 }),
		});
		const Two = local("app.two", { version: 1, params: {}, members: { both: method(int()), sum: int() } });
		const Sum = defineRegistry<{ readonly a: number; readonly b: number }, number>("app.sum", { version: 1 });
		const { host } = await loadedPlugins(
			{
				"@app/sum": (host) => {
					host.serve(Sum, { compose: (table) => table.reduce((n, { value }) => n + value.a + value.b, 0) });
					host.serve(Two, (_, self) => {
						const doc = self.document(Doc);
						self.contribute(Sum, doc);
						return {
							sum: self.derive([self.registry(Sum)], ([n]) => n),
							both: async (n: number, ctx) => {
								await self.tx(async (tx) => {
									const d = await tx.draft(doc);
									d.a = n;
									d.b = n;
								}, ctx);
								return null;
							},
						};
					});
				},
			},
			{ telemetry },
		);
		const two = await host.get(Two, {}, context);
		const sums: number[] = [];
		const watch = await two.sum.watch(context);
		watch.start(async (call) => {
			if (call.kind === "value") sums.push(call.value);
		});
		const base = counts()["chord.registry.composes"]!;
		await two.both(2, context);
		await delivered();
		// One commit, both fields: one compose in its batch, one frame of the derive over it.
		expect(sums).toEqual([4]);
		expect(counts()["chord.registry.composes"]).toBe(base + 1);
		await host.close(context);
	});

	it("reports a conflict once per episode", async () => {
		const Routes = defineRegistry<Readonly<Record<string, string>>, ReadonlyMap<string, TableItem<string>>>(
			"app.routes",
			{ version: 1 },
		);
		const { host, errors } = await loadedPlugins({
			"@app/a": (_, self) => self.contribute(Routes, { "/x": "a" }),
			"@app/b": setter(Routes, { "/x": "b" } as Readonly<Record<string, string>>, (n) => ({
				"/x": "b",
				[`/${n}`]: "b",
			})),
			"@app/http": (host) =>
				host.serve(Routes, { compose: (table, { report }) => keyedEntries(table, (c) => c, report) }),
		});
		const routes = await host.registry(Routes, context);
		expect(routes.value.get("/x")).toEqual({ value: "a", plugin: "@app/a" });
		const setters = await host.get(Setter, {}, context);
		await setters.set(1, context);
		void routes.value;
		await setters.set(2, context);
		void routes.value;
		expect(errors).toEqual([
			{
				kind: "registry_conflict",
				registry: "app.routes",
				message: '"/x" is contributed twice',
				plugins: ["@app/a", "@app/b"],
			},
		]);
		await host.close(context);
	});

	it("a throwing compose: reported once, a failed call, `.value` keeps the last good composition; the next good one heals", async () => {
		const Count = defineRegistry<number, number>("app.count", { version: 1 });
		const { host, errors } = await loadedPlugins({
			"@app/count": (host) => {
				host.serve(Count, {
					compose: (table) => {
						const sum = table.reduce((n, { value }) => n + value, 0);
						if (sum < 0) throw new Error(`negative: ${sum}`);
						return sum;
					},
				});
				setter(Count, 1, (n) => n)(host);
			},
		});
		const count = await host.registry(Count, context);
		const calls: NativeWatchCall<number>[] = [];
		const watch = await count.watch(context);
		watch.start(async (call) => void calls.push(call));
		const setters = await host.get(Setter, {}, context);
		await setters.set(-1, context);
		await setters.set(-2, context);
		await delivered();
		expect(count.value).toBe(1);
		expect(errors).toEqual([{ kind: "registry_failed", registry: "app.count", error: new Error("negative: -1") }]);
		await setters.set(1, context);
		await delivered();
		// The heal is a value call, also when its value is the last good one.
		expect(calls).toEqual([
			{ kind: "failed", error: new Error("negative: -1") },
			{ kind: "value", value: 1 },
		]);
		await setters.set(3, context);
		await delivered();
		expect(calls.at(-1)).toEqual({ kind: "value", value: 3 });
		await host.close(context);
	});

	it("before any good composition, `.value` throws the error and `host.registry` rejects with it at its readyTimeout", async () => {
		const Broken = defineRegistry<number, number>("app.broken", { version: 1 });
		const { host, errors } = await loadedPlugins({
			"@app/broken": (host) =>
				host.serve(Broken, {
					compose: () => {
						throw new Error("bug");
					},
				}),
		});
		await expect(host.registry(Broken, context, { readyTimeout: 5 })).rejects.toThrow("bug");
		expect(kinds(errors)).toEqual(["registry_failed"]);
		await host.close(context);
	});
});
