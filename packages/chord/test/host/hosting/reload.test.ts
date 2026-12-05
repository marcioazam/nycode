// A host's reload (hosting/reload.ts): a fate whose object ended while an earlier fate started.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, local } from "../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../src/host/index.ts";
import { constant } from "../../../src/state/index.ts";
import { flushed } from "../../support/observation.ts";

/** A host-lifetime object: its routine's abort listener runs plugin code while its reload fate starts. */
const Trigger = local("app.trigger", { version: 1, params: {}, members: { n: int() } });

/** An object with params, which ends once its last reference is released. */
const Victim = local("app.victim", { version: 1, params: { id: int() }, members: { id: int() } });

describe("reload: a fate on an object that ended while an earlier fate started", () => {
	// U07-CH10-002: `Trigger`'s fate (first: it was created at load) aborts its routine, whose listener releases the last
	// reference of `Victim` (second): the object is `ended` when its own fate starts.
	it("reports it ended and goes on with the reload", async () => {
		let releaseVictim: (() => void) | undefined;
		let starts = 0;
		const pair = () =>
			defineFacet((h) => {
				h.serve(Trigger, (_, self) => {
					self.onLive(async (ctx) => {
						starts++;
						await new Promise<void>((resolve) => {
							ctx.abortSignal?.addEventListener(
								"abort",
								() => {
									const release = releaseVictim;
									releaseVictim = undefined;
									release?.();
									resolve();
								},
								{ once: true },
							);
						});
					});
					return { n: constant(1) };
				});
				h.serve(Victim, ({ id }) => ({ id: constant(id) }));
			});
		const host = createHost({ onError: () => {} });
		await host.load([{ name: "@app/pair", facet: pair() }], context);
		await flushed();
		expect(starts).toBe(1);
		const victim = await host.get(Victim, { id: 1 }, context);
		releaseVictim = () => victim.release();

		const report = await host.reload([{ name: "@app/pair", facet: pair() }], context);

		expect(releaseVictim).toBeUndefined();
		expect(report.objects.map(({ kind }) => kind)).toEqual(["restarted", "ended"]);
		expect(report.objects[1]?.object).toContain("app.victim");
		// The reload went on: the trigger runs its new code, and a new victim is served by the new code.
		await vi.waitFor(() => expect(starts).toBe(2));
		const again = await host.get(Victim, { id: 1 }, context);
		expect(again.id.value).toBe(1);
		again.release();
		await host.close(context);
	});
});
