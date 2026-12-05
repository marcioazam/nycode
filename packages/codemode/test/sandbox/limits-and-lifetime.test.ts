import { describe, expect, it } from "vitest";
import { MAX_OUTPUT_CHARS, MAX_OUTPUT_ITEMS, MAX_TIMEOUT_MS } from "../../src/index.ts";
import { describeEachBackend } from "./backends.ts";

describeEachBackend(({ createSandbox, newSandbox }) => {
	describe("limits and lifetime", () => {
		it("rejects a deadline no timer can honor, instead of ending at once or never", async () => {
			const sandbox = createSandbox();
			// NaN and -Infinity armed no timer; past setTimeout's maximum (`MAX_TIMEOUT_MS`, which also bounds the
			// script's own `timeout_ms`) the timer fired after 1 ms.
			for (const timeoutMs of [Number.NaN, Number.NEGATIVE_INFINITY, MAX_TIMEOUT_MS + 1]) {
				await expect(sandbox.execute("return 1", { timeoutMs }), String(timeoutMs)).rejects.toThrow("timeoutMs");
				expect(
					() => sandbox.start("return 1", { startedAt: 0, seed: 0, timeoutMs, onCall: () => {} }),
					String(timeoutMs),
				).toThrow("timeoutMs");
				expect(() => newSandbox({ timeoutMs }), String(timeoutMs)).toThrow("timeoutMs");
			}
			expect(await sandbox.execute("return 1", { timeoutMs: MAX_TIMEOUT_MS })).toMatchObject({ ok: true, value: 1 });
		});

		it("rejects a memory limit QuickJS would read as no limit or as another one", () => {
			// QuickJS takes a 32-bit size: it truncates to an integer, reads 0 as no limit, and wraps a negative number or one
			// past 32 bits (`2 ** 32 + 1000` became a 1000-byte limit, `0.5`, `NaN` and `-1` lifted the limit).
			const invalid = [0, 0.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32, 2 ** 32 + 1000];
			for (const memoryLimitBytes of invalid) {
				expect(() => newSandbox({ memoryLimitBytes }), String(memoryLimitBytes)).toThrow("memoryLimitBytes");
			}
			for (const memoryLimitBytes of [1, 64 * 1024 * 1024, 0xffff_ffff]) {
				expect(() => newSandbox({ memoryLimitBytes }), String(memoryLimitBytes)).not.toThrow();
			}
		});

		it("terminates a synchronous infinite loop on timeout", async () => {
			const sandbox = createSandbox();
			const started = performance.now();
			const result = await sandbox.execute("while (true) {}", { timeoutMs: 200 });
			expect(result).toMatchObject({ ok: false, error: { kind: "timeout" } });
			expect(performance.now() - started).toBeLessThan(5_000);
		});

		it("runs without a deadline when timeoutMs is Infinity", async () => {
			const sandbox = createSandbox([
				{ name: "wait", execute: () => new Promise((r) => setTimeout(() => r("late"), 50)) },
			]);
			const result = await sandbox.execute("return await tools.wait()", { timeoutMs: Number.POSITIVE_INFINITY });
			expect(result).toMatchObject({ ok: true, value: "late" });
		});

		it("fails a script that waits on a promise nothing can settle", async () => {
			const sandbox = createSandbox([{ name: "echo", execute: (args) => args }]);
			const result = await sandbox.execute("await tools.echo(1); await new Promise(() => {}); return 'never'", {
				timeoutMs: Number.POSITIVE_INFINITY,
			});
			expect(result).toMatchObject({
				ok: false,
				error: { kind: "script", message: expect.stringContaining("can never settle") },
			});
			// Returning while a call is still pending is not a stall.
			const returned = await sandbox.execute("tools.echo(2); return 'early'", {
				timeoutMs: Number.POSITIVE_INFINITY,
			});
			expect(returned).toMatchObject({ ok: true, value: "early" });
		});

		it("terminates a microtask-spinning loop on timeout", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute("while (true) await null", { timeoutMs: 200 });
			expect(result).toMatchObject({ ok: false, error: { kind: "timeout" } });
		});

		it("aborts via signal and cancels in-flight calls", async () => {
			const controller = new AbortController();
			let toolSignal: AbortSignal | undefined;
			// Resolves on each call, so the test waits for the worker instead of a fixed delay.
			let called: () => void = () => {};
			const nextCall = () =>
				new Promise<void>((resolve) => {
					called = resolve;
				});
			const sandbox = createSandbox([
				{
					name: "hang",
					execute: (_args, { signal }) => {
						toolSignal = signal;
						called();
						return new Promise(() => {});
					},
				},
			]);
			const firstCall = nextCall();
			const promise = sandbox.execute("await tools.hang(); return 'never'");
			await firstCall;
			controller.abort(new Error("user cancelled"));
			expect(toolSignal?.aborted).toBe(false);
			const result = await sandbox.execute("await tools.hang()", { signal: controller.signal });
			expect(result).toMatchObject({ ok: false, error: { kind: "aborted", message: "user cancelled" } });

			const second = new AbortController();
			const secondCall = nextCall();
			const pending = sandbox.execute("await tools.hang(); return 'never'", { signal: second.signal });
			await secondCall;
			second.abort();
			const aborted = await pending;
			expect(aborted).toMatchObject({ ok: false, error: { kind: "aborted" } });
			expect(aborted.calls).toMatchObject([{ name: "hang", status: "cancelled" }]);
			expect(toolSignal?.aborted).toBe(true);

			await sandbox.close();
			expect(await promise).toMatchObject({ ok: false, error: { kind: "aborted", message: "Sandbox closed" } });
		});

		// #10283: the host keeps all output, so a script that prints in a loop must not grow it without bound.
		it("fails a script whose output passes the limits, even if it catches the error", async () => {
			const sandbox = createSandbox();
			for (const print of ["text(s)", "console.log(s)", 'image("data:image/png;base64," + p)']) {
				const result = await sandbox.execute(`
					const s = "x".repeat(1 << 20);
					const p = "iVBORw0KGgoA" + "A".repeat(1 << 20);
					for (;;) { try { ${print}; } catch {} }
				`);
				expect(result).toMatchObject({
					ok: false,
					error: {
						kind: "script",
						name: "RangeError",
						message: expect.stringContaining("script output exceeded"),
					},
				});
				const chars = result.output.reduce(
					(sum, item) => sum + (item.type === "text" ? item.text.length : item.data.length),
					0,
				);
				expect(chars).toBeLessThanOrEqual(MAX_OUTPUT_CHARS);
				expect(chars).toBeGreaterThan(MAX_OUTPUT_CHARS - (2 << 20));
			}

			const empty = await sandbox.execute(`for (;;) text("");`);
			expect(empty).toMatchObject({ ok: false, error: { name: "RangeError" } });
			expect(empty.output).toHaveLength(MAX_OUTPUT_ITEMS);
		});

		it("rejects execute after close", async () => {
			const sandbox = createSandbox();
			await sandbox.close();
			await expect(sandbox.execute("return 1")).rejects.toThrow(/closed/);
		});

		it("runs executions in parallel without sharing state", async () => {
			const sandbox = createSandbox();
			const results = await Promise.all([
				sandbox.execute("globalThis.shared = 'a'; await null; return globalThis.shared"),
				sandbox.execute("globalThis.shared = 'b'; await null; return globalThis.shared"),
				sandbox.execute("return typeof globalThis.shared"),
			]);
			expect(results.map((result) => (result.ok ? result.value : result.error))).toEqual(["a", "b", "undefined"]);
		});

		it("turns deep recursion into a catchable RangeError", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute(`
				let depth = 0;
				function dive() { depth++; dive(); }
				try { dive(); } catch (error) { return [error.name, depth > 1000]; }
			`);
			expect(result).toMatchObject({ ok: true, value: ["RangeError", true] });
		});
	});
});
