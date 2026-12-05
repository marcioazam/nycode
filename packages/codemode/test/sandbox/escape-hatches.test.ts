import { describe, expect, it } from "vitest";
import { describeEachBackend, echo } from "./backends.ts";

describeEachBackend(({ createSandbox }) => {
	describe("escape hatches", () => {
		it("has no host globals", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`
				return [
					typeof process, typeof require, typeof module, typeof setTimeout, typeof fetch,
					typeof WebAssembly, typeof std, typeof os, typeof globalThis.constructor,
				]
			`);
			expect(result).toMatchObject({
				ok: true,
				value: [
					"undefined",
					"undefined",
					"undefined",
					"undefined",
					"undefined",
					"undefined",
					"undefined",
					"undefined",
					"function",
				],
			});
		});

		it("keeps eval and Function inside the VM", async () => {
			// Code generation is allowed: it can only produce more code in the same wasm instance.
			const sandbox = createSandbox([echo]);
			const result = await sandbox.execute(`
				return [
					eval("typeof process"),
					new Function("return typeof process")(),
					tools.echo.constructor("return typeof require")(),
					(async () => {}).constructor("return typeof setTimeout")() instanceof Promise,
				];
			`);
			expect(result).toMatchObject({ ok: true, value: ["undefined", "undefined", "undefined", true] });
		});

		it("rejects dynamic import", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`
				try { await import("node:fs"); return "imported"; } catch (error) { return error.constructor.name; }
			`);
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.value).not.toBe("imported");
		});

		// #10444: the prelude shares the built-ins with the script, so patching them could corrupt what
		// the prelude sends to the host.
		it("ignores patches to built-ins and built-in globals", async () => {
			const sandbox = createSandbox([echo]);
			const result = await sandbox.execute(`
				Array.prototype.toJSON = () => null;
				Object.prototype.toJSON = () => 5;
				Promise.prototype.then = () => {};
				Map.prototype.get = () => undefined;
				globalThis.JSON = { stringify: () => "x", parse: () => "x" };
				store("k", [1]);
				return [await tools.echo([2]), JSON.stringify({ a: 1 })];
			`);
			expect(result).toMatchObject({ ok: true, value: [[2], '{"a":1}'], storeWrites: { set: { k: [1] } } });
		});

		it("freezes intrinsics that are only reachable from instances", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`
				return [
					Object.getPrototypeOf(function* () {}).prototype,
					Object.getPrototypeOf(async function () {}),
					Object.getPrototypeOf(Int8Array).prototype,
					Object.getPrototypeOf([][Symbol.iterator]()),
					Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),
					Object.getPrototypeOf(new Map()[Symbol.iterator]()),
					Object.getPrototypeOf(/a/[Symbol.matchAll]("")),
				].every((object) => Object.isFrozen(object));
			`);
			expect(result).toMatchObject({ ok: true, value: true });
		});

		it("still lets instances override properties of frozen prototypes", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`
				const object = {};
				object.toString = () => "custom";
				function Legacy() {}
				Legacy.prototype = Object.create(Error.prototype);
				Legacy.prototype.constructor = Legacy;
				const bare = new Error();
				bare.message = "set later";
				class MyError extends Error {
					constructor(message) {
						super(message);
						this.name = "MyError";
					}
				}
				let patched = "silent";
				try { Error.prototype.name = "Patched"; } catch (error) { patched = error.constructor.name; }
				return [String(object), new Legacy().constructor === Legacy, bare.message, new MyError("x").name, Error.prototype.name, patched];
			`);
			expect(result).toMatchObject({
				ok: true,
				value: ["custom", true, "set later", "MyError", "Error", "TypeError"],
			});
		});

		it("reports errors whose name or message is not a string", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute("const error = new Error('x'); error.message = 42; throw error;");
			expect(result).toMatchObject({ ok: false, error: { kind: "script", name: "Error", message: "42" } });
		});

		it("keeps tools and console frozen", async () => {
			const sandbox = createSandbox([echo]);
			const result = await sandbox.execute(`
				try { tools.echo = () => 'nope'; } catch {}
				try { tools.extra = () => 'nope'; } catch {}
				try { globalThis.tools = null; } catch {}
				return ["extra" in tools, await tools.echo('still')];
			`);
			expect(result).toMatchObject({ ok: true, value: [false, "still"] });
		});
	});
});
