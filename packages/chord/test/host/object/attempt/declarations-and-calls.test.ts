// An Attempt's declarations, calls, the call path's cost and remote variants.

import { createHook } from "node:async_hooks";
import { describe, expect, expectTypeOf, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import {
	arr,
	int,
	local,
	method,
	type NamedQuery,
	type OrderedRows,
	obj,
	remote,
	str,
	type TickName,
} from "../../../../src/contracts/index.ts";
import {
	allow,
	createHost,
	defineFacet,
	type HostError,
	type ListHandle,
	type Self,
	type StoreSelf,
	type WholeList,
} from "../../../../src/host/index.ts";
import { defineRegistry } from "../../../../src/registries/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { loaded, Server } from "../../../support/hosts.ts";
import { tickLabel } from "../../../support/links.ts";
import { failures, metered, rejection } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import { List, Page } from "./attempt-test-support.ts";

describe("declarations", () => {
	it("are valid only while the factory runs", async () => {
		let later: Self | undefined;
		const { host } = await loaded((h) =>
			h.serve(Page, (_, self) => {
				later = self;
				return { label: constant(""), slow: async () => null };
			}),
		);
		await host.get(Page, { id: 1 }, context);
		expect(() => later!.document(List)).toThrow("app.page(1): self.document is valid only in the factory");
		expect(() => later!.derive([], () => 1)).toThrow("self.derive is valid only in the factory");
		expect(() => later!.get(Page, { id: 2 })).toThrow("self.get is valid only in the factory");
		expect(() =>
			later!.open(
				async () => null,
				() => {},
			),
		).toThrow("self.open is valid only in the factory");
		const Names = defineRegistry<string, number>("app.names", { version: 1 });
		expect(() => later!.registry(Names)).toThrow("self.registry is valid only in the factory");
		expect(() => later!.writable(1)).toThrow("self.writable is valid only in the factory");
		expect(() => later!.retryOn()).toThrow("self.retryOn is valid only in the factory");
	});

	it("contribute only in host-lifetime objects (R21): `Self` has no `contribute`, a declaration error at runtime", async () => {
		expectTypeOf<Self>().not.toHaveProperty("contribute");
		expectTypeOf<StoreSelf>().toHaveProperty("contribute");
		const Names = defineRegistry<string, number>("app.names", { version: 1 });
		const Store = local("app.store", { version: 1, params: {}, members: {} });
		const { host } = await loaded((h) => {
			h.serve(Names, { compose: (table) => table.length });
			h.serve(Page, (_, self) => {
				(self as unknown as StoreSelf).contribute(Names, "page");
				return { label: constant(""), slow: async () => null };
			});
			h.serve(Store, (_, self) => {
				self.contribute(Names, "a");
				self.contribute(Names, "b");
				return {};
			});
		});
		await expect(host.get(Page, { id: 1 }, context)).rejects.toThrow(
			"app.page(1): self.contribute is valid only in a local type with empty params",
		);
		await expect(host.get(Store, {}, context)).rejects.toThrow(
			"app.store: registry app.names is contributed to twice",
		);
		await host.close(context);
	});

	it("type a whole list's handle without more, a paged one's with it (ERNDL-1411)", () => {
		type Row = { readonly id: string };
		const whole = (self: Self, rows: OrderedRows<Row>, named: NamedQuery<Row, { group: string }>) =>
			[self.list("rows", rows), self.list("named", [[named, { group: "a" }]])] as const;
		const paged = (self: Self, rows: OrderedRows<Row>) => self.list("rows", rows, { first: 3 });
		expectTypeOf<ReturnType<typeof whole>>().toEqualTypeOf<readonly [WholeList<Row>, WholeList<Row>]>();
		expectTypeOf<ReturnType<typeof paged>>().toEqualTypeOf<ListHandle<Row>>();
		expectTypeOf<WholeList<Row>>().not.toHaveProperty("more");
	});

	// Round 1 (Astra): TypeScript reflects the last overload; the whole forms listed last made `Parameters` and
	// `ReturnType` of `Self["list"]` give the whole form and broke helpers typed by them.
	it("keep the paged forms last: helpers typed by Self['list'] see the options and more", () => {
		expectTypeOf<Parameters<Self["list"]>[2]>().toEqualTypeOf<{ readonly first: number }>();
		expectTypeOf<ReturnType<Self["list"]>>().toEqualTypeOf<ListHandle<unknown>>();
	});

	it("refuse a document definition declared twice", async () => {
		const Twice = local("app.twice", { version: 1, params: { n: int() }, members: {} });
		const { host } = await loaded((h) =>
			h.serve(Twice, (_, self) => {
				[self.document(List), self.document(List)];
				return {};
			}),
		);
		await expect(host.get(Twice, { n: 2 }, context)).rejects.toThrow(
			'app.twice(2): document "list" is declared twice',
		);
	});
});

describe("calls", () => {
	it("check arguments with L1 and pass arguments and results by reference", async () => {
		const seen: unknown[] = [];
		const result = { items: [] };
		const Echo = local("app.echo", {
			version: 1,
			params: {},
			members: { echo: method(obj({ text: str() }), obj({ items: arr(str()) })), none: method() },
		});
		const { host } = await loaded((h) =>
			h.serve(Echo, () => ({
				echo: async (args) => {
					seen.push(args);
					return result;
				},
				// A method without arguments gets only the context.
				none: async (...args) => {
					seen.push(args.length);
					return null;
				},
			})),
		);
		const echo = await host.get(Echo, {}, context);
		const args = { text: "t" };
		expect(await echo.echo(args, context)).toBe(result);
		expect(await echo.none(context)).toBeNull();
		expect(seen).toEqual([args, 1]);
		expect(seen[0]).toBe(args);
		// @ts-expect-error: an unknown field
		expect(await rejection(echo.echo({ text: "t", extra: 1 }, context))).toMatchObject({
			code: "invalid",
			reason: "args",
		});
	});

	it("take a plain value or a synchronous throw from a handler that is no async function", async () => {
		const Plain = local("app.plain", {
			version: 1,
			params: {},
			members: { value: method(undefined, int()), fail: method() },
		});
		const { host } = await loaded((h) =>
			// Plugin code is bundled without type checks.
			h.serve(Plain, () => ({
				value: (() => 7) as never,
				fail: (() => {
					throw new Error("sync throw");
				}) as never,
			})),
		);
		const plain = await host.get(Plain, {}, context);
		expect(await plain.value(context)).toBe(7);
		await expect(plain.fail(context)).rejects.toThrow("sync throw");
	});

	it("cost one validation per call and one compilation per method", async () => {
		const telemetry = await metered();
		// A fresh declaration: compiled checks are cached per contract.
		const Fresh = local("app.store", { version: 1, params: {}, members: { add: method(obj({ text: str() })) } });
		const { host } = await loaded((h) => h.serve(Fresh, () => ({ add: async () => null })));
		const store = await host.get(Fresh, {}, context);
		await store.add({ text: "a" }, telemetry.context);
		await store.add({ text: "b" }, telemetry.context);
		expect(telemetry.counts()).toEqual({ "chord.data.compilations": 1, "chord.data.validations": 2 });
	});
});

describe("the call path's cost", () => {
	it("makes at most 19 promises per local call (a guard: the drain and the cleanups share one reaction)", async () => {
		const Touch = local("app.touch", { version: 1, params: {}, members: { touch: method() } });
		const { host } = await loaded((h) => h.serve(Touch, () => ({ touch: async () => null })));
		const ref = await host.get(Touch, {}, context);
		await ref.touch(context);
		let promises = 0;
		// Every `then` makes a promise: one more reaction per call shows here (HEAD before the cleanups made 20).
		const hook = createHook({
			init: (_id, type) => {
				if (type === "PROMISE") promises++;
			},
		});
		hook.enable();
		try {
			for (let call = 0; call < 100; call++) await ref.touch(context);
		} finally {
			hook.disable();
		}
		expect(promises / 100).toBeLessThanOrEqual(19);
		await host.close(context);
	});
});

describe("given members (slice 15 §1.3, D149)", () => {
	const Two = remote("app.two", {
		version: 1,
		params: {},
		hostAddress: () => Server(),
		state: { n: int(), secret: int() },
		events: { pinged: int() },
		methods: { bump: method(), read: method() },
		ticks: {
			seeSecret: { gives: ["secret"] },
			hear: { gives: ["pinged"] },
			bumper: { gives: ["bump"] },
			export: { label: tickLabel("export") },
		},
	});
	const owner = { kind: "owner" } as const;

	/** A host acting as `owner` whose factory for `Two` returns `implementation`; its admission grants `granted`. */
	async function two(implementation: () => unknown, granted: TickName<typeof Two>[]) {
		const errors: HostError[] = [];
		const host = createHost<typeof owner>({
			address: Server(),
			principal: owner,
			onError: (error) => errors.push(error),
		});
		const facet = defineFacet<typeof owner>((h) =>
			h.serve(Two, () => implementation() as never, { admit: () => constant(allow({ granted })) }),
		);
		await host.load([{ name: "@test/app", facet }], context);
		return { host, errors };
	}

	/** An implementation of every member, counting the builders it runs. */
	function counting(built: string[]) {
		return () => ({
			n: constant(1),
			secret: () => {
				built.push("secret");
				return constant(2);
			},
			pinged: () => {
				built.push("pinged");
				return constant(0) as never;
			},
			bump: async () => null,
			read: async () => null,
		});
	}

	it("a builder nobody was granted is never called; the reference has the plain members only", async () => {
		const built: string[] = [];
		const { host } = await two(counting(built), ["export"]);
		const ref = await host.get(Two, {}, context);
		expect(built).toEqual([]);
		expect([ref.n.value, ref.secret, ref.pinged, ref.bump, typeof ref.read]).toEqual([
			1,
			undefined,
			undefined,
			undefined,
			"function",
		]);
		expect([...ref.granted]).toEqual(["export"]);
	});

	it("a granted member is built and there; the factory gets the ticks and the members they give as a set", async () => {
		let seen: ReadonlySet<string> | undefined;
		const built: string[] = [];
		const errors: HostError[] = [];
		const host = createHost<typeof owner>({ address: Server(), principal: owner, onError: (e) => errors.push(e) });
		const facet = defineFacet<typeof owner>((h) =>
			h.serve(
				Two,
				(_params, _principal, { granted }, self) => {
					seen = granted;
					const pinged = self.events<number>();
					return { ...counting(built)(), pinged: () => pinged };
				},
				{ admit: () => constant(allow({ granted: ["seeSecret", "hear", "bumper"] })) },
			),
		);
		await host.load([{ name: "@test/app", facet }], context);
		const ref = await host.get(Two, {}, context);
		expect([...seen!]).toEqual(["bumper", "hear", "seeSecret", "bump", "pinged", "secret"]);
		expect(built).toEqual(["secret"]);
		expect(ref.secret?.value).toBe(2);
		expect(await ref.bump?.(context)).toBe(null);
		expect(errors).toEqual([]);
	});

	it("a call to a grantable method no longer granted fails forbidden, not invalid/member", async () => {
		const Grants = local("app.grants", {
			version: 1,
			params: {},
			members: { names: arr(str()), set: method(arr(str())) },
		});
		const host = createHost<typeof owner>({ address: Server(), principal: owner, onError: () => {} });
		const facet = defineFacet<typeof owner>((h) => {
			h.serve(Grants, (_params, self) => {
				const names = self.writable<string[]>(["bumper"]);
				return {
					names: self.derive([names], ([value]) => value),
					set: async (next) => {
						names.set(next);
						return null;
					},
				};
			});
			h.serve(Two, counting([]), {
				admit: (_params, _principal, self) =>
					self.derive([self.get(Grants, {}).names], ([names]) =>
						allow({ granted: names as TickName<typeof Two>[] }),
					),
			});
		});
		await host.load([{ name: "@test/app", facet }], context);
		const ref = await host.get(Two, {}, context);
		const bump = ref.bump!;
		const grants = await host.get(Grants, {}, context);
		await grants.set([], context);
		await waitLive(ref);
		expect(ref.bump).toBe(undefined);
		// A function taken while it was granted is refused by the rebuilt object.
		expect(await rejection(bump(context))).toEqual({ code: "forbidden", message: 'app.two has not granted "bump"' });
		await host.close(context);
	});

	it.each([
		[
			"a missing plain member",
			() => ({ n: constant(1), secret: () => constant(2), pinged: () => constant(0), bump: async () => null }),
			"read: a method is a function",
		],
		["an extra member", () => ({ ...counting([])(), other: constant(1) }), "other: not a member"],
		[
			"a grantable state member that is no builder",
			() => ({ ...counting([])(), secret: constant(2) }),
			"secret: a grantable member is a function (a builder of its state or events)",
		],
	])("%s fails the activation broken", async (_, implementation, message) => {
		const { host, errors } = await two(implementation, ["seeSecret"]);
		expect(await rejection(host.get(Two, {}, context))).toEqual({
			code: "unavailable",
			message: `app.two: ${message}`,
		});
		expect(failures(errors)).toEqual(["app.two: broken"]);
	});

	it("granted names that are no tick break the attempt naming them: unknown, a plain member, a given member", async () => {
		for (const name of ["missing", "read", "bump"]) {
			const { host, errors } = await two(counting([]), [name as "export"]);
			const failed = await rejection(host.get(Two, {}, context));
			expect(failed).toMatchObject({ code: "unavailable" });
			expect(String((failed as { message: string }).message)).toContain(
				`app.two: its admission granted "${name}": no tick of its contract`,
			);
			expect(failures(errors)).toEqual(["app.two: broken"]);
		}
	});
});
