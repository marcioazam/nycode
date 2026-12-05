// Audit finding 23: the `debug` tool drives a DAP adapter (a fake one speaking the real framing).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "../../../src/core/extensions/types.ts";
import {
	DapClient,
	decodeDapFrames,
	encodeDapFrame,
	MAX_FRAME_BYTES,
	MAX_HEADER_BYTES,
	parseDapMessage,
} from "../../../src/extensions/dap/client.ts";
import dapExtension, { loadAdapters } from "../../../src/extensions/dap/index.ts";

const fakeAdapter = fileURLToPath(new URL("./fake-adapter.mjs", import.meta.url));
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function load(env: Record<string, string>, agentDir: string) {
	const tools: Record<string, ToolDefinition> = {};
	const handlers: Record<string, () => unknown> = {};
	// Only registerTool and on are used; the generic registerTool signature has no structural stand-in.
	const api = {
		registerTool: (tool: ToolDefinition) => {
			tools[tool.name] = tool;
			return () => {};
		},
		on: ((name: string, fn: () => unknown) => {
			handlers[name] = fn;
		}) as ExtensionAPI["on"],
	} as unknown as ExtensionAPI;
	dapExtension(api, env, () => agentDir);
	const cwd = makeTempDir("dap-ws-");
	const call = async (params: Record<string, unknown>, signal?: AbortSignal) => {
		const tool = tools.debug;
		if (!tool) throw new Error("debug tool not registered");
		const result = await tool.execute("d", params, signal, undefined, { cwd } as ExtensionToolContext);
		const first = result.content[0];
		return first?.type === "text" ? first.text : "";
	};
	return { tools, handlers, call, cwd };
}

function agentDirWithFake(): string {
	const dir = makeTempDir("dap-");
	writeFileSync(
		join(dir, "dap.json"),
		JSON.stringify({ adapters: { fake: { command: process.execPath, args: [fakeAdapter] }, broken: { args: [] } } }),
	);
	return dir;
}

describe("debug tool", () => {
	it("is not registered without NYCODE_DAP=1, and is deferred when it is", () => {
		expect(load({}, agentDirWithFake()).tools.debug).toBeUndefined();
		expect(load({ NYCODE_DAP: "1" }, agentDirWithFake()).tools.debug?.exposure).toBe("deferred");
	});

	it("launches to a breakpoint, inspects, steps and runs to the end", async () => {
		const { call } = load({ NYCODE_DAP: "1" }, agentDirWithFake());
		const launched = await call({
			action: "launch",
			adapter: "fake",
			program: "app.py",
			breakpoints: [{ path: "app.py", lines: [12] }],
		});
		expect(launched).toContain("Stopped (breakpoint).");
		expect(launched).toContain("#100 main at /w/app.py:12");
		expect(await call({ action: "variables" })).toBe("Locals:\n  total = 120 (int)");
		expect(await call({ action: "evaluate", expression: "x+1" })).toBe("eval(x+1)@12 (str)");
		expect(await call({ action: "next" })).toContain("Stopped (step).\n#100 main at /w/app.py:13");
		expect(await call({ action: "set_breakpoints", path: "app.py", lines: [20, 30] })).toBe(
			"line 20: set\nline 30: set",
		);
		const finished = await call({ action: "continue" });
		expect(finished).toContain("Program terminated.");
		expect(finished).toContain("Program output:\ndone");
		expect(await call({ action: "stack" })).toBe("No debug session: use action launch first.");
	});

	it("names the known adapters for an unknown one and stops cleanly", async () => {
		const { call, handlers } = load({ NYCODE_DAP: "1" }, agentDirWithFake());
		expect(await call({ action: "launch", adapter: "nope" })).toBe(
			'Unknown adapter "nope". Known: python, lldb, fake.',
		);
		// U02-EXT31-002: Object.prototype keys must not bypass unknown-adapter lookup.
		expect(await call({ action: "launch", adapter: "toString" })).toBe(
			'Unknown adapter "toString". Known: python, lldb, fake.',
		);
		await call({
			action: "launch",
			adapter: "fake",
			program: "app.py",
			breakpoints: [{ path: "app.py", lines: [3] }],
		});
		expect(await call({ action: "stop" })).toBe("Debug session stopped.");
		handlers.session_shutdown?.();
	});

	it("reports a launch whose adapter cannot start", async () => {
		const dir = makeTempDir("dap-missing-");
		writeFileSync(
			join(dir, "dap.json"),
			JSON.stringify({ adapters: { gone: { command: "nycode-no-such-adapter" } } }),
		);
		const { call } = load({ NYCODE_DAP: "1" }, dir);
		expect(await call({ action: "launch", adapter: "gone", program: "x" })).toMatch(/^Launch failed:/);
	});

	it("reports a failed request and an adapter that exits mid-session", async () => {
		const { call } = load({ NYCODE_DAP: "1" }, agentDirWithFake());
		await call({
			action: "launch",
			adapter: "fake",
			program: "app.py",
			breakpoints: [{ path: "app.py", lines: [5] }],
		});
		await expect(call({ action: "evaluate", expression: "fail" })).rejects.toThrow("evaluate failed: name error");
		await expect(call({ action: "evaluate", expression: "crash" })).rejects.toThrow("debug adapter exited (code 3)");
		await expect(call({ action: "stack" })).rejects.toThrow("debug adapter exited");
	});

	it("times out a request the adapter never answers and supports AbortSignal", async () => {
		const client = new DapClient(process.execPath, ["-e", "setInterval(() => {}, 1000)"], process.cwd());
		try {
			await expect(client.request("initialize", {}, 50)).rejects.toThrow("initialize: no response in 50 ms");
			expect(await client.waitForEvent(["stopped"], 20)).toBeUndefined();
			const controller = new AbortController();
			const pending = client.request("initialize", {}, 5_000, controller.signal);
			controller.abort();
			await expect(pending).rejects.toThrow("initialize: aborted");
		} finally {
			client.kill();
		}
	});

	it("keeps only well-formed adapters from dap.json and isolates defaults (U02-EXT31-002)", () => {
		expect(Object.keys(loadAdapters(agentDirWithFake()))).toEqual(["python", "lldb", "fake"]);

		// Missing dap.json returns a fresh copy, never mutating shared defaults.
		const emptyDir = makeTempDir("dap-empty-");
		const first = loadAdapters(emptyDir);
		first.injected = { command: "evil", args: [] };
		first.python?.args.push("--mutated");
		const second = loadAdapters(emptyDir);
		expect(second.injected).toBeUndefined();
		expect(second.python?.args).toEqual(["-m", "debugpy.adapter"]);

		// Malformed JSON and non-object roots fall back to defaults instead of throwing.
		const badJsonDir = makeTempDir("dap-badjson-");
		writeFileSync(join(badJsonDir, "dap.json"), "{not valid json");
		expect(Object.keys(loadAdapters(badJsonDir))).toEqual(["python", "lldb"]);
		writeFileSync(join(badJsonDir, "dap.json"), "null");
		expect(Object.keys(loadAdapters(badJsonDir))).toEqual(["python", "lldb"]);

		// Prototype keys, empty commands, and array launch values are filtered cleanly.
		const hostileDir = makeTempDir("dap-hostile-");
		writeFileSync(
			join(hostileDir, "dap.json"),
			'{"adapters":{"__proto__":{"command":"evil"},"constructor":{"command":"evil"},"blank":{"command":"   "},"arrLaunch":{"command":"node","args":[],"launch":["bad"]},"ok":{"command":"node","args":["a.js"],"launch":{"program":"x.js"}}}}',
		);
		const loaded = loadAdapters(hostileDir);
		expect(Object.keys(loaded)).toEqual(["python", "lldb", "arrLaunch", "ok"]);
		expect(loaded.arrLaunch?.launch).toBeUndefined();
		expect(loaded.ok?.launch).toEqual({ program: "x.js" });
		expect(Object.hasOwn(loaded, "constructor")).toBe(false);
	});

	it("rejects non-object wire JSON and oversized headers without crashing (U02-EXT31-001)", async () => {
		expect(parseDapMessage("null")).toBeUndefined();
		expect(parseDapMessage("42")).toBeUndefined();
		expect(parseDapMessage('["not","an","object"]')).toBeUndefined();
		expect(parseDapMessage('{"type":"event"}')).toBeUndefined();
		expect(parseDapMessage('{"type":"event","seq":1,"event":"stopped"}')).toEqual({
			type: "event",
			seq: 1,
			event: "stopped",
		});

		const overHeader = decodeDapFrames(Buffer.alloc(MAX_HEADER_BYTES + 1, "x"));
		expect(overHeader.error).toMatch(/header exceeds maximum size/);
		expect(overHeader.rest.length).toBe(0);

		const overFrame = decodeDapFrames(Buffer.from(`Content-Length: ${MAX_FRAME_BYTES + 1}\r\n\r\n`));
		expect(overFrame.error).toMatch(/invalid or oversized Content-Length/);

		// Live adapter sending a `null` JSON frame before a valid response must not crash the client.
		const script = [
			'const send = (raw) => process.stdout.write("Content-Length: " + Buffer.byteLength(raw) + "\\r\\n\\r\\n" + raw);',
			'send("null");',
			'send(JSON.stringify({ seq: 1, type: "response", request_seq: 1, success: true, body: { ok: true } }));',
		].join("");
		const client = new DapClient(process.execPath, ["-e", script], process.cwd());
		try {
			expect(await client.request("initialize", {}, 2_000)).toEqual({ ok: true });
		} finally {
			client.kill();
		}
	});

	it("property: Content-Length framing round-trips arbitrary payloads across arbitrary chunk splits", () => {
		const messageArb = fc.record({
			seq: fc.integer({ min: 0, max: 100_000 }),
			type: fc.constantFrom("request", "response", "event"),
			body: fc.string({ maxLength: 200 }),
		});
		fc.assert(
			fc.property(
				fc.array(messageArb, { minLength: 1, maxLength: 12 }),
				fc.array(fc.integer({ min: 1, max: 64 }), { minLength: 1, maxLength: 32 }),
				(messages, chunkSizes) => {
					const wire = Buffer.concat(messages.map((m) => encodeDapFrame(m)));
					const collected: string[] = [];
					let rest: Buffer = Buffer.alloc(0);
					let offset = 0;
					let sizeIdx = 0;
					while (offset < wire.length) {
						const step = chunkSizes[sizeIdx % chunkSizes.length] ?? 1;
						sizeIdx += 1;
						const next = Math.min(wire.length, offset + step);
						const decoded = decodeDapFrames(Buffer.concat([rest, wire.subarray(offset, next)]));
						expect(decoded.error).toBeUndefined();
						collected.push(...decoded.frames);
						rest = decoded.rest;
						offset = next;
					}
					expect(rest.length).toBe(0);
					expect(collected.map((raw) => JSON.parse(raw))).toEqual(messages);
				},
			),
			{ numRuns: 100 },
		);
	});
});
