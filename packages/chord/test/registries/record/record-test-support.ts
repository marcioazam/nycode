// Registries and contributions shared by the registry record tests of this directory.

import { int, local, method } from "../../../src/contracts/index.ts";
import type { HostError } from "../../../src/host/index.ts";
import { ChordObject } from "../../../src/host/object/object.ts";
import { defineRegistry, type Registry, type RegistryTable } from "../../../src/registries/index.ts";
import type { loadedPlugins } from "../../support/hosts.ts";
import { instancesOf } from "../../support/observation.ts";

export const objects = instancesOf(ChordObject, "attempt");

/** A registry whose composition is its table as `plugin:type=value` strings. */
export const Names = defineRegistry<string, readonly string[]>("app.names", { version: 1 });

export const listed = (table: RegistryTable<string>): readonly string[] =>
	table.map(({ plugin, type, value }) => `${plugin}:${type ?? ""}=${value}`);

/** A host-lifetime object contributing a writable it sets with `set`. */
export const Setter = local("app.setter", { version: 1, params: {}, members: { set: method(int()) } });

/** Serves `Setter` contributing a writable of `R`'s contribution type, `initial` first, `set(n)` makes `of(n)`. */
export function setter<C>(R: Registry<C, unknown>, initial: C, of: (n: number) => C) {
	return (host: Parameters<Parameters<typeof loadedPlugins>[0][string]>[0]) =>
		host.serve(Setter, (_, self) => {
			const value = self.writable(initial);
			self.contribute(R, value);
			return {
				set: async (n: number) => {
					value.set(of(n));
					return null;
				},
			};
		});
}

export function kinds(errors: readonly HostError[]): string[] {
	return errors.map((error) => error.kind);
}
