import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CodemodeSandbox } from "../../src/index.ts";

const sandboxes: CodemodeSandbox[] = [];

afterEach(async () => {
	await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.close()));
});

describe("worker host", () => {
	it("accepts a worker path string", async () => {
		const workerPath = fileURLToPath(new URL("../../src/runtime/worker.ts", import.meta.url));
		const sandbox = new CodemodeSandbox({ workerUrl: workerPath });
		sandboxes.push(sandbox);
		expect(await sandbox.execute("return 1")).toMatchObject({ ok: true, value: 1 });
	});

	it("reports a missing worker file as a sandbox error", async () => {
		const sandbox = new CodemodeSandbox({ workerUrl: new URL("./does-not-exist.js", import.meta.url) });
		sandboxes.push(sandbox);
		expect(await sandbox.execute("return 1")).toMatchObject({ ok: false, error: { kind: "sandbox" } });
	});

	it("reports a failing wasm module as a sandbox error", async () => {
		const sandbox = new CodemodeSandbox({ wasm: Promise.reject(new Error("no wasm")) });
		sandboxes.push(sandbox);
		expect(await sandbox.execute("return 1")).toMatchObject({
			ok: false,
			error: { kind: "sandbox", message: "Failed to load QuickJS: no wasm" },
		});
	});

	// #10725: Node 24/26 `--watch` posts dependency reports on the worker channel.
	it("ignores Node --watch notifications from the worker", async () => {
		const sandbox = new CodemodeSandbox({ workerUrl: new URL("../fixtures/raw-worker.ts", import.meta.url) });
		sandboxes.push(sandbox);
		const result = await sandbox.execute(
			JSON.stringify([
				{ "watch:require": ["/worker.js"] },
				{ "watch:import": ["file:///worker.js"] },
				{ type: "done", ok: true, value: "42", writes: "[]" },
			]),
		);
		expect(result).toMatchObject({ ok: true, value: 42 });
	});

	// #10444: a malformed payload from the worker must fail the run as a sandbox error instead of
	// throwing in the host's message listener and never settling.
	it.each([
		[{ type: "done", ok: true, value: "1", writes: "null" }, "store writes are not an array"],
		[{ type: "done", ok: true, value: "1", writes: "[1]" }, "store writes contain a malformed entry"],
		[{ type: "done", ok: true, value: "1", writes: '[["k", "{"]]' }, 'store value for "k" is not valid JSON'],
		[{ type: "done", ok: true, value: "{", writes: "[]" }, "return value is not valid JSON"],
		[{ type: "done", ok: false, error: "5" }, "script error is not an object"],
		[{ type: "done", ok: false, error: "{}" }, "script error is malformed"],
		[{ type: "nonsense" }, "unknown message from the worker"],
	])("reports a broken bridge as a sandbox error: %j", async (message, reason) => {
		const sandbox = new CodemodeSandbox({ workerUrl: new URL("../fixtures/raw-worker.ts", import.meta.url) });
		sandboxes.push(sandbox);
		const result = await sandbox.execute(JSON.stringify(message));
		expect(result).toMatchObject({ ok: false, error: { kind: "sandbox" } });
		expect(result.ok ? undefined : result.error.message).toContain(`Sandbox bridge broken: ${reason}`);
	});
});
