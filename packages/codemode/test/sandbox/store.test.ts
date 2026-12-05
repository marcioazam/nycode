import { describe, expect, it } from "vitest";
import { describeEachBackend } from "./backends.ts";

describeEachBackend(({ createSandbox, newSandbox }) => {
	describe("store and load", () => {
		it("reads the snapshot and reports writes", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(
				`
				const seen = load("counter");
				store("counter", seen + 1);
				store("list", [1, { a: null }]);
				store("old", undefined);
				return [seen, load("counter"), load("missing"), load("old")];
			`,
				{ store: { counter: 41, old: "x" } },
			);
			expect(result).toMatchObject({
				ok: true,
				// undefined array elements become null in the JSON round trip of the return value.
				value: [41, 42, null, null],
				storeWrites: { set: { counter: 42, list: [1, { a: null }] }, delete: ["old"] },
			});
		});

		it("returns copies, so mutating a loaded value does not change the store", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(
				`const value = load("obj"); value.a = 2; const kept = { b: 1 }; store("kept", kept); kept.b = 2;
				return [load("obj").a, load("kept").b];`,
				{ store: { obj: { a: 1 } } },
			);
			expect(result).toMatchObject({ ok: true, value: [1, 1], storeWrites: { set: { kept: { b: 1 } } } });
		});

		it("rejects invalid keys, values, and oversized writes inside the script", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`
				const attempt = (fn) => { try { fn(); return "ok"; } catch (error) { return error.name; } };
				return [
					attempt(() => store(1, "x")),
					attempt(() => load({})),
					attempt(() => store("fn", () => 1)),
					attempt(() => store("big", "x".repeat(300 * 1024))),
					attempt(() => { for (let i = 0; i < 8; i++) store("k" + i, "x".repeat(200 * 1024)); }),
				];
			`);
			expect(result).toMatchObject({
				ok: true,
				value: ["TypeError", "TypeError", "TypeError", "RangeError", "RangeError"],
			});
		});

		it("explains oversized writes", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`store("img", "x".repeat(300 * 1024));`);
			expect(result.ok).toBe(false);
			if (result.ok) return;
			expect(result.error.message).toContain('store("img") value has 307202 characters of JSON');
			expect(result.error.message).toContain("Show images with image()");
		});

		it("reserves the store and load names", () => {
			const execute = () => undefined;
			expect(() => newSandbox({ globals: [{ name: "store", execute }] })).toThrow(/Invalid global/);
			expect(() => newSandbox({ globals: [{ name: "load", execute }] })).toThrow(/Invalid global/);
		});
	});
});
