// The lsp extension end to end against a fake language server (fixtures/fake-server.mjs): post-edit
// diagnostics on write/edit, the five tools, once-per-session failure text and shutdown.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR } from "../../../src/config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "../../../src/core/tools/truncate.ts";
import { hasConfiguredLspServers } from "../../../src/extensions/lsp/_shared/config/config.ts";
import lspExtension from "../../../src/extensions/lsp/index.ts";
import { formatUnknownResult, registerDiagnosticsRenderer } from "../../../src/extensions/lsp/render.ts";

const fakeServer = fileURLToPath(new URL("./fixtures/fake-server.mjs", import.meta.url));
const savedAgentDir = process.env[ENV_AGENT_DIR];

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
interface Tool {
	execute(
		id: string,
		params: unknown,
		signal: undefined,
		onUpdate: undefined,
		ctx: ExtensionContext,
	): Promise<unknown>;
}

let workspace: string;
let ctx: ExtensionContext;
const handlers = new Map<string, Handler>();
const tools = new Map<string, Tool>();
const renderers: string[] = [];

let activeTools: string[];
let setActiveTools: ReturnType<typeof vi.fn>;

function writeServers(servers: unknown[]) {
	writeFileSync(path.join(process.env[ENV_AGENT_DIR] ?? "", "lsp.json"), JSON.stringify({ servers }));
}

const fakeServerConfig = {
	id: "fake",
	include: ["**/*.txt"],
	rootMarkers: ["marker.root"],
	bin: process.execPath,
	args: [fakeServer],
	cwd: "{root}",
	diagnosticsWaitMs: 200,
	startupTimeoutMs: 10_000,
};

beforeEach(() => {
	const base = realpathSync(mkdtempSync(path.join(tmpdir(), "lsp-ext-")));
	const agentDir = path.join(base, "agent");
	process.env[ENV_AGENT_DIR] = agentDir;
	mkdirSync(agentDir, { recursive: true });
	workspace = path.join(base, "ws");
	mkdirSync(workspace);
	writeFileSync(path.join(workspace, "marker.root"), "");
	writeFileSync(path.join(workspace, "bad.txt"), "BAD\n");
	writeFileSync(path.join(workspace, "good.txt"), "fine\n");
	ctx = { cwd: workspace, hasUI: false } as unknown as ExtensionContext; // only cwd, hasUI and signal are read
	handlers.clear();
	tools.clear();
	renderers.length = 0;
	activeTools = ["read", "bash", "lsp_diagnostics", "lsp_hover", "lsp_definition", "lsp_references", "lsp_symbols"];
	setActiveTools = vi.fn((next: string[]) => {
		activeTools = next;
	});
	const api = {
		on: (name: string, fn: Handler) => handlers.set(name, fn),
		registerTool: (tool: { name: string } & Tool) => tools.set(tool.name, tool),
		registerMessageRenderer: (type: string) => renderers.push(type),
		// session_start reads experimental.lspV2 (achado 13); the real API always has getSettings.
		getSettings: () => ({}),
		getActiveTools: () => [...activeTools],
		setActiveTools,
	};
	lspExtension(api as unknown as ExtensionAPI);
});

afterEach(async () => {
	await handlers.get("session_shutdown")?.({}, ctx);
	if (savedAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
	else process.env[ENV_AGENT_DIR] = savedAgentDir;
});

const afterWrite = (file: string, isError = false) =>
	handlers.get("tool_result")?.(
		{ toolName: "write", isError, input: { path: file }, content: [{ type: "text", text: "ok" }] },
		ctx,
	);
const callTool = async (name: string, params: unknown) => {
	const result = (await tools.get(name)?.execute("id", params, undefined, undefined, ctx)) as {
		content: { text: string }[];
	};
	return result.content[0]?.text ?? "";
};

describe("registration", () => {
	it("registers the five tools, the session_start, tool_result and session_shutdown hooks and the diagnostics renderer", () => {
		expect([...tools.keys()].sort()).toEqual([
			"lsp_definition",
			"lsp_diagnostics",
			"lsp_hover",
			"lsp_references",
			"lsp_symbols",
		]);
		expect([...handlers.keys()].sort()).toEqual(["session_shutdown", "session_start", "tool_result"]);
		expect(renderers).toEqual(["lsp-diagnostics"]);
	});

	it("deactivates lsp_* tools on session_start when no LSP server is configured", async () => {
		expect(await hasConfiguredLspServers(workspace)).toBe(false);
		await handlers.get("session_start")?.({}, ctx);
		expect(setActiveTools).toHaveBeenCalledWith(["read", "bash"]);
		expect(activeTools).toEqual(["read", "bash"]);
	});

	it("keeps lsp_* tools active when an enabled global server exists, and deactivates when all are disabled", async () => {
		writeServers([fakeServerConfig]);
		expect(await hasConfiguredLspServers(workspace)).toBe(true);
		await handlers.get("session_start")?.({}, ctx);
		expect(setActiveTools).not.toHaveBeenCalled();

		writeServers([{ ...fakeServerConfig, enabled: false }]);
		expect(await hasConfiguredLspServers(workspace)).toBe(false);
		await handlers.get("session_start")?.({}, ctx);
		expect(setActiveTools).toHaveBeenCalledWith(["read", "bash"]);
	});

	it("detects an untrusted project .nycode/lsp.json without prompting at startup", async () => {
		const projectDir = path.join(workspace, CONFIG_DIR_NAME);
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(path.join(projectDir, "lsp.json"), JSON.stringify({ servers: [fakeServerConfig] }));
		const select = vi.fn();
		const uiCtx = { cwd: workspace, hasUI: true, ui: { select } } as unknown as ExtensionContext;
		expect(await hasConfiguredLspServers(workspace)).toBe(true);
		await handlers.get("session_start")?.({}, uiCtx);
		expect(select).not.toHaveBeenCalled();
		expect(setActiveTools).not.toHaveBeenCalled();
	});
});

describe("post-edit diagnostics", () => {
	beforeEach(() => writeServers([fakeServerConfig]));

	it("appends only the errors to the tool result of a write", async () => {
		const result = (await afterWrite("bad.txt")) as { content: { type: string; text: string }[] };
		expect(result.content).toHaveLength(2);
		expect(result.content[0]?.text).toBe("ok");
		const text = result.content[1]?.text ?? "";
		expect(text).toContain("⚠️ fake:\nbad.txt:1:1 - error: fake: bad token [7]");
		expect(text).not.toContain("just a warning");
	});

	it("adds nothing for a clean file, a failed tool, another tool or a file no server matches", async () => {
		expect(await afterWrite("good.txt")).toBeUndefined();
		expect(await afterWrite("bad.txt", true)).toBeUndefined();
		expect(
			await handlers.get("tool_result")?.({ toolName: "bash", isError: false, input: {}, content: [] }, ctx),
		).toBeUndefined();
		writeFileSync(path.join(workspace, "notes.md"), "BAD");
		expect(await afterWrite("notes.md")).toBeUndefined();
	});
	it("resolves promptly after publishDiagnostics instead of sleeping for the full diagnosticsWaitMs", async () => {
		writeServers([{ ...fakeServerConfig, diagnosticsWaitMs: 1_500 }]);
		// Warm up the LSP process first so startup time does not skew the post-edit wait.
		await afterWrite("good.txt");
		const start = Date.now();
		const result = (await afterWrite("bad.txt")) as { content: { type: string; text: string }[] };
		const elapsed = Date.now() - start;
		expect(result.content[1]?.text ?? "").toContain("error: fake: bad token [7]");
		expect(elapsed).toBeLessThan(800);
	});
});

describe("tools", () => {
	beforeEach(() => writeServers([fakeServerConfig]));

	it("lsp_diagnostics syncs unedited files on demand and reports clean files with no diagnostics", async () => {
		const goodFile = path.join(workspace, "good.txt");
		expect(await callTool("lsp_diagnostics", { path: "good.txt" })).toBe(
			`LSP diagnostics:\n\n✅ no diagnostics recorded for ${goodFile}`,
		);
		// bad.txt was never edited in this session: lsp_diagnostics must open and sync it on demand.
		const text = await callTool("lsp_diagnostics", { path: "bad.txt" });
		expect(text).toContain("error: fake: bad token [7]");
		expect(text).toContain("warning: fake: just a warning");
	});

	it("formatUnknownResult truncates oversized LSP payloads within DEFAULT_MAX_LINES and DEFAULT_MAX_BYTES", () => {
		const hugeReferences = Array.from({ length: 5_000 }, (_, i) => ({
			uri: `file:///workspace/src/file-${i}.ts`,
			range: { start: { line: i, character: 0 }, end: { line: i, character: 10 } },
		}));
		const out = formatUnknownResult(hugeReferences);
		expect(out).toContain("[Output truncated:");
		expect(out.split("\n").length).toBeLessThanOrEqual(DEFAULT_MAX_LINES);
		expect(Buffer.byteLength(out, "utf-8")).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
	});

	it("lsp_hover forwards the request to the matching server", async () => {
		expect(JSON.parse(await callTool("lsp_hover", { path: "bad.txt", line: 0, character: 0 }))).toEqual({
			contents: "fake hover",
		});
	});

	it("reports when no server matches the file", async () => {
		writeFileSync(path.join(workspace, "notes.md"), "x");
		expect(await callTool("lsp_symbols", { path: "notes.md" })).toBe("No matching LSP server for notes.md");
	});
});

describe("server failures", () => {
	it("reports a missing binary, then backs off before the next attempt", async () => {
		writeServers([{ ...fakeServerConfig, bin: "nycode-no-such-language-server" }]);
		const first = (await afterWrite("bad.txt")) as { content: { text: string }[] };
		expect(first.content[1]?.text).toContain("fake: LSP binary not found: nycode-no-such-language-server");
		const second = (await afterWrite("bad.txt")) as { content: { text: string }[] };
		expect(second.content[1]?.text).toMatch(/fake: unavailable \(.*LSP binary not found.*\); retry after /);
	});

	it("skips servers whose root markers are missing without a warning", async () => {
		writeServers([{ ...fakeServerConfig, rootMarkers: ["no-such-marker.zz"] }]);
		expect(await afterWrite("bad.txt")).toBeUndefined();
	});

	it("formatUnknownResult handles values where JSON.stringify returns undefined", () => {
		expect(formatUnknownResult(Symbol("lsp"))).toBe("Symbol(lsp)");
	});

	it("registerDiagnosticsRenderer strips terminal escape sequences from diagnostic output", () => {
		let renderer:
			| ((
					message: { content: unknown; details?: unknown },
					options: unknown,
					theme: {
						bg: (_k: string, v: string) => string;
						fg: (_k: string, v: string) => string;
						bold: (v: string) => string;
					},
			  ) => { render: (w: number) => string[] })
			| undefined;
		registerDiagnosticsRenderer({
			registerMessageRenderer: (_type: string, fn: typeof renderer) => {
				renderer = fn;
			},
		} as unknown as ExtensionAPI);
		const box = renderer?.(
			{ content: "a.ts:1:1 - error: \u001b]52;c;YQ==\u0007\u001b[31mbad\u001b[0m" },
			{},
			{ bg: (_k, v) => v, fg: (_k, v) => v, bold: (v) => v },
		);
		const rendered = box?.render(80).join("\n") ?? "";
		expect(rendered).toContain("bad");
		expect(rendered).not.toContain("\u001b");
	});
});
