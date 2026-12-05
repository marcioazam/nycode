import { describe, expect, it } from "vitest";
import { describeEachBackend, echo } from "./backends.ts";

describeEachBackend(({ createSandbox, newSandbox }) => {
	describe("tools", () => {
		it("exposes tools as async functions and records calls", async () => {
			const seen: unknown[] = [];
			const sandbox = createSandbox([
				{
					name: "add",
					execute: (args) => {
						seen.push(args);
						const { a, b } = args as { a: number; b: number };
						return { sum: a + b };
					},
				},
			]);
			const result = await sandbox.execute(`
				const first = await tools.add({ a: 1, b: 2 });
				const second = await tools.add({ a: first.sum, b: 10 });
				return second.sum;
			`);
			expect(result).toMatchObject({ ok: true, value: 13 });
			expect(seen).toEqual([
				{ a: 1, b: 2 },
				{ a: 3, b: 10 },
			]);
			expect(result.calls.map((call) => [call.name, call.status])).toEqual([
				["add", "ok"],
				["add", "ok"],
			]);
			expect(result.calls.every((call) => call.durationMs >= 0)).toBe(true);
		});

		it("runs concurrent calls and lists tool names", async () => {
			const sandbox = createSandbox([
				echo,
				{ name: "delay", execute: (args) => new Promise((resolve) => setTimeout(() => resolve(args), 20)) },
			]);
			const result = await sandbox.execute(`
				const [a, b, c] = await Promise.all([tools.delay(1), tools.delay(2), tools.echo(3)]);
				return { values: [a, b, c], names: Object.keys(tools) };
			`);
			expect(result).toMatchObject({ ok: true, value: { values: [1, 2, 3], names: ["echo", "delay"] } });
		});

		it("exposes tools under normalized identifiers and lists them in ALL_TOOLS", async () => {
			const sandbox = createSandbox([
				{ name: "my-tool", description: "Dashes", execute: () => "dash" },
				{ name: "my_tool", description: "Shadowed", execute: () => "underscore" },
				{ name: "mcp__docs__search", execute: () => "mcp" },
			]);
			const result = await sandbox.execute(`
				try { ALL_TOOLS.push({}); } catch {}
				return {
					all: ALL_TOOLS,
					calls: [await tools.my_tool(), await tools["my-tool"](), await tools.mcp__docs__search()],
				};
			`);
			expect(result).toMatchObject({
				ok: true,
				value: {
					all: [
						{ name: "my_tool", description: "Dashes" },
						{ name: "mcp__docs__search", description: "" },
					],
					calls: ["dash", "dash", "mcp"],
				},
			});
		});

		it("passes undefined arguments and results through", async () => {
			const sandbox = createSandbox([{ name: "noop", execute: (args) => args }]);
			const result = await sandbox.execute("return [await tools.noop(), await tools.noop(null)]");
			expect(result).toMatchObject({ ok: true, value: [null, null] });
		});

		it("turns tool errors into catchable Errors in the script", async () => {
			const sandbox = createSandbox([
				{
					name: "fail",
					execute: () => {
						throw new Error("tool exploded");
					},
				},
			]);
			const result = await sandbox.execute(`
				try {
					await tools.fail();
					return "no error";
				} catch (error) {
					return { isError: error instanceof Error, message: error.message };
				}
			`);
			expect(result).toMatchObject({ ok: true, value: { isError: true, message: "tool exploded" } });
			expect(result.calls).toMatchObject([{ name: "fail", status: "error" }]);
		});

		it("rejects calls to unknown tools", async () => {
			const sandbox = createSandbox();
			const result = await sandbox.execute("return await tools.missing()");
			expect(result).toMatchObject({ ok: false, error: { kind: "script", name: "TypeError" } });
		});

		it("aborts unawaited calls when the script returns", async () => {
			let aborted = false;
			const sandbox = createSandbox([
				{
					name: "slow",
					execute: (_args, { signal }) =>
						new Promise((_resolve, reject) => {
							signal.addEventListener("abort", () => {
								aborted = true;
								reject(new Error("aborted"));
							});
						}),
				},
			]);
			const result = await sandbox.execute("tools.slow(); return 'early'");
			expect(result).toMatchObject({ ok: true, value: "early" });
			expect(result.calls).toMatchObject([{ name: "slow", status: "cancelled" }]);
			expect(aborted).toBe(true);
		});

		it("names close matches when a script reads a tool that does not exist", async () => {
			const sandbox = createSandbox([echo, { name: "web-search", execute: () => "" }]);
			const attempt = async (expression: string) => {
				const result = await sandbox.execute(`return ${expression};`);
				return result.ok ? result.value : result.error.message;
			};
			expect(await attempt("tools.Echo")).toBe(
				'tools.Echo does not exist. Did you mean tools.echo? ALL_TOOLS lists every tool; searchTools(query) finds tools by topic. Check for a member with "Echo" in tools.',
			);
			expect(await attempt("tools.websearch")).toContain("Did you mean tools.web_search?");
			expect(await attempt("tools.nothing")).toContain("Available: echo, web_search.");
			expect(
				await attempt("['echo' in tools, 'nothing' in tools, String(tools.toString), JSON.stringify(tools)]"),
			).toEqual([true, false, "undefined", "{}"]);
		});

		it("supports register and unregister between executions", async () => {
			const sandbox = createSandbox();
			sandbox.registerTool(echo);
			expect(() => sandbox.registerTool(echo)).toThrow(/already registered/);
			expect(sandbox.tools.map((tool) => tool.name)).toEqual(["echo"]);
			expect(await sandbox.execute("return await tools.echo('a')")).toMatchObject({ ok: true, value: "a" });
			expect(sandbox.unregisterTool("echo")).toBe(true);
			expect(await sandbox.execute("return 'echo' in tools")).toMatchObject({ ok: true, value: false });
		});
	});

	describe("globals", () => {
		it("exposes globals as top-level functions without recording them as calls", async () => {
			const seen: unknown[] = [];
			const sandbox = newSandbox({
				tools: [echo],
				globals: [{ name: "attach", execute: (args) => void seen.push(args) }],
			});
			const result = await sandbox.execute(`
				await attach({ ref: 1 });
				attach("not awaited");
				return [typeof attach, typeof globalThis.attach, await tools.echo(2)];
			`);
			expect(result).toMatchObject({ ok: true, value: ["function", "function", 2] });
			expect(result.calls.map((call) => call.name)).toEqual(["echo"]);
			// Messages are handled in order, so an unawaited global still runs before the script settles.
			expect(seen).toEqual([{ ref: 1 }, "not awaited"]);
		});

		it("groups namespaced globals and spreads arguments on request", async () => {
			const seen: unknown[] = [];
			const sandbox = newSandbox({
				globals: [
					{ name: "models.list", spread: true, execute: (args) => void seen.push(args) },
					{ name: "models.first", execute: (args) => args },
				],
			});
			const result = await sandbox.execute(`
				await models.list("classifier", undefined, 3);
				await models.list();
				try { models.extra = 1; } catch {}
				return [Object.keys(models), await models.first("a", "ignored"), "extra" in models];
			`);
			expect(result).toMatchObject({ ok: true, value: [["list", "first"], "a", false] });
			// undefined array elements become null in the JSON round trip.
			expect(seen).toEqual([["classifier", null, 3], []]);
		});

		it("names the members of a namespace when a script reads one that does not exist", async () => {
			const execute = () => undefined;
			const sandbox = newSandbox({
				globals: [
					{ name: "models.classify", execute },
					{ name: "models.generateImages", execute },
				],
			});
			const result = await sandbox.execute("await models.generateImage();");
			expect(result.ok).toBe(false);
			if (result.ok) return;
			expect(result.error.message).toBe(
				'models.generateImage does not exist. Did you mean models.generateImages? Check for a member with "generateImage" in models.',
			);
		});

		it("rejects invalid and reserved global names", () => {
			const execute = () => undefined;
			for (const name of ["a.b.c", "a.", ".a", "tools.x", "store.x", "a.not-valid"]) {
				expect(() => newSandbox({ globals: [{ name, execute }] }), name).toThrow(/Invalid global/);
			}
			expect(() =>
				newSandbox({
					globals: [
						{ name: "models", execute },
						{ name: "models.list", execute },
					],
				}),
			).toThrow(/conflicts with the namespace/);
			expect(() => newSandbox({ globals: [{ name: "not-valid", execute }] })).toThrow(/Invalid global/);
			expect(() => newSandbox({ globals: [{ name: "tools", execute }] })).toThrow(/Invalid global/);
			expect(() => newSandbox({ globals: [{ name: "console", execute }] })).toThrow(/Invalid global/);
		});
	});
});
