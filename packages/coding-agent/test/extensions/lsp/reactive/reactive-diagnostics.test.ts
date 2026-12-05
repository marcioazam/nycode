// Audit finding 11: the post-edit wait ends when the server publishes, the ledger drops errors
// already shown, and `symbol` resolves the character offset.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Diagnostic } from "vscode-languageserver-protocol";
import { ENV_AGENT_DIR } from "../../../../src/config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import {
	DIAGNOSTICS_QUIET_MS,
	DiagnosticsLedger,
	DiagnosticsStore,
} from "../../../../src/extensions/lsp/diagnostics.ts";
import lspExtension, { resolveCharacter } from "../../../../src/extensions/lsp/index.ts";

const error = (message: string, line = 0): Diagnostic => ({
	range: { start: { line, character: 0 }, end: { line, character: 1 } },
	message,
	severity: 1,
});

describe("DiagnosticsStore.waitForPublish", () => {
	it("returns shortly after a publish instead of waiting for the ceiling", async () => {
		const store = new DiagnosticsStore();
		const started = Date.now();
		setTimeout(() => store.set("s", "/r", "file:///r/a.ts", [error("x")]), 30);
		await store.waitForPublish("s", "/r", "/r/a.ts", started, 1, 5000);
		expect(Date.now() - started).toBeLessThan(30 + DIAGNOSTICS_QUIET_MS + 300);
		expect(store.get("s", "/r", "/r/a.ts")?.diagnostics).toHaveLength(1);
	});

	it("counts a publish that arrived before the wait started", async () => {
		const store = new DiagnosticsStore();
		const since = Date.now();
		store.set("s", "/r", "file:///r/a.ts", []);
		const started = Date.now();
		await store.waitForPublish("s", "/r", "/r/a.ts", since, 1, 5000);
		expect(Date.now() - started).toBeLessThan(DIAGNOSTICS_QUIET_MS + 300);
	});

	// ohmypi audit review: a late publish for the previous document version must not end the wait.
	it("ignores a publish for an older document version", async () => {
		const store = new DiagnosticsStore();
		const started = Date.now();
		setTimeout(() => store.set("s", "/r", "file:///r/a.ts", [error("stale")], 1), 10);
		setTimeout(() => store.set("s", "/r", "file:///r/a.ts", [], 2), 300);
		await store.waitForPublish("s", "/r", "/r/a.ts", started, 2, 5000);
		expect(Date.now() - started).toBeGreaterThanOrEqual(300);
		expect(store.get("s", "/r", "/r/a.ts")).toBeUndefined();
	});

	it("gives up at the ceiling for a silent server and rejects on abort", async () => {
		const store = new DiagnosticsStore();
		const started = Date.now();
		await store.waitForPublish("s", "/r", "/r/a.ts", started, 1, 50);
		expect(Date.now() - started).toBeGreaterThanOrEqual(45);
		const controller = new AbortController();
		const waiting = store.waitForPublish("s", "/r", "/r/a.ts", Date.now(), 1, 5000, controller.signal);
		controller.abort();
		await expect(waiting).rejects.toThrow("aborted");
	});
});

describe("DiagnosticsLedger", () => {
	it("reports an error once, forgets it when fixed and reports it again when it returns", () => {
		const ledger = new DiagnosticsLedger();
		expect(ledger.filterNew("/a", [error("e1"), error("e2", 3)])).toHaveLength(2);
		expect(ledger.filterNew("/a", [error("e1", 1), error("e2", 4)])).toEqual([]);
		expect(ledger.filterNew("/a", [error("e2", 4), error("e3")]).map((d) => d.message)).toEqual(["e3"]);
		expect(ledger.filterNew("/a", [error("e1")]).map((d) => d.message)).toEqual(["e1"]);
		expect(ledger.filterNew("/b", [error("e1")])).toHaveLength(1);
	});

	it("ignores warnings", () => {
		expect(new DiagnosticsLedger().filterNew("/a", [{ ...error("w"), severity: 2 }])).toEqual([]);
	});
});

describe("resolveCharacter", () => {
	it("uses the symbol's offset on the line when found", () => {
		expect(resolveCharacter("a\nconst value = foo(bar);", 1, 0, "foo")).toBe(14);
		expect(resolveCharacter("a\nconst value", 1, 3, "missing")).toBe(3);
		expect(resolveCharacter("a", 0, 7)).toBe(7);
	});
});

describe("extension wiring", () => {
	const fakeServer = fileURLToPath(new URL("../fixtures/fake-server.mjs", import.meta.url));
	const savedAgentDir = process.env[ENV_AGENT_DIR];
	const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => Promise<unknown>>();
	const tools = new Map<string, { parameters: { properties: Record<string, unknown> } }>();
	let ctx: ExtensionContext;

	function setup() {
		const base = realpathSync(mkdtempSync(path.join(tmpdir(), "lsp-reactive-")));
		const agentDir = path.join(base, "agent");
		process.env[ENV_AGENT_DIR] = agentDir;
		mkdirSync(agentDir, { recursive: true });
		const workspace = path.join(base, "ws");
		mkdirSync(workspace);
		writeFileSync(path.join(workspace, "marker.root"), "");
		writeFileSync(path.join(workspace, "bad.txt"), "BAD\n");
		const server = {
			id: "fake",
			include: ["**/*.txt"],
			rootMarkers: ["marker.root"],
			bin: process.execPath,
			args: [fakeServer],
			cwd: "{root}",
			diagnosticsWaitMs: 5000,
			startupTimeoutMs: 10_000,
		};
		writeFileSync(path.join(agentDir, "lsp.json"), JSON.stringify({ servers: [server] }));
		ctx = { cwd: workspace, hasUI: false } as unknown as ExtensionContext;
		handlers.clear();
		tools.clear();
		lspExtension({
			on: (name: string, fn: (event: unknown, ctx: ExtensionContext) => Promise<unknown>) => handlers.set(name, fn),
			registerTool: (tool: { name: string; parameters: { properties: Record<string, unknown> } }) =>
				tools.set(tool.name, tool),
			registerMessageRenderer: () => undefined,
		} as unknown as ExtensionAPI);
	}

	const afterWrite = () =>
		handlers.get("tool_result")?.(
			{ toolName: "write", isError: false, input: { path: "bad.txt" }, content: [{ type: "text", text: "ok" }] },
			ctx,
		) as Promise<{ content: { text: string }[] } | undefined>;

	afterEach(async () => {
		await handlers.get("session_shutdown")?.({}, ctx);
		vi.unstubAllEnvs();
		if (savedAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = savedAgentDir;
	});

	it("returns long before diagnosticsWaitMs once the server has published", async () => {
		setup();
		await afterWrite(); // server start-up
		const started = Date.now();
		const result = await afterWrite();
		expect(Date.now() - started).toBeLessThan(1500);
		expect(result?.content[1]?.text).toContain("bad token");
	});

	it("does not repeat an unchanged error under NYCODE_LSP_LEDGER=1", async () => {
		vi.stubEnv("NYCODE_LSP_LEDGER", "1");
		setup();
		expect((await afterWrite())?.content[1]?.text).toContain("bad token");
		expect(await afterWrite()).toBeUndefined();
	});

	it("adds the symbol parameter only under NYCODE_LSP_SYMBOL=1", async () => {
		setup();
		expect(tools.get("lsp_hover")?.parameters.properties.symbol).toBeUndefined();
		vi.stubEnv("NYCODE_LSP_SYMBOL", "1");
		setup();
		expect(tools.get("lsp_hover")?.parameters.properties.symbol).toBeDefined();
		expect(tools.get("lsp_references")?.parameters.properties.symbol).toBeDefined();
	});
});
