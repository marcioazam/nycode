// Achado 13 (B-02), experimental.lspV2: diagnostics never read as clean when the server is cold, absent or slow; late
// results follow with the next tool result; open dependents are reported; and the navigation/refactoring tools work
// against a fake language server, refusing edits outside the workspace.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../../src/config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { applyTextEdits, formatCalls, formatLocations, planWorkspaceEdit } from "../../../../src/core/lsp/actions.ts";
import { LateAdvisoryQueue, withWallBudget } from "../../../../src/core/lsp/budget.ts";
import { dependentsOf, MAX_CASCADE_FILES } from "../../../../src/core/lsp/cascade.ts";
import { verdictLine } from "../../../../src/core/lsp/verdict.ts";
import lspExtension from "../../../../src/extensions/lsp/index.ts";
import { registerLspActions } from "../../../../src/extensions/lsp/tools.ts";

const fakeServer = fileURLToPath(new URL("../fixtures/fake-server.mjs", import.meta.url));
const saved = { agentDir: process.env[ENV_AGENT_DIR], flag: process.env.NYCODE_EXP_LSP_V2 };
type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
type Tool = {
	execute(id: string, params: unknown, s: undefined, u: undefined, ctx: ExtensionContext): Promise<unknown>;
};

let workspace: string;
let ctx: ExtensionContext;
let handlers: Map<string, Handler>;
let tools: Map<string, Tool>;

function load(slowInit = false) {
	const base = realpathSync(mkdtempSync(path.join(tmpdir(), "lsp-v2-")));
	const agentDir = path.join(base, "agent");
	process.env[ENV_AGENT_DIR] = agentDir;
	process.env.NYCODE_EXP_LSP_V2 = "1";
	mkdirSync(agentDir, { recursive: true });
	workspace = path.join(base, "ws");
	mkdirSync(workspace);
	writeFileSync(path.join(workspace, "marker.root"), "");
	const server = { id: "fake", include: ["**/*.txt"], rootMarkers: ["marker.root"], bin: process.execPath };
	writeFileSync(
		path.join(agentDir, "lsp.json"),
		JSON.stringify({
			servers: [
				{
					...server,
					args: [fakeServer, ...(slowInit ? ["--slow-init"] : [])],
					cwd: "{root}",
					diagnosticsWaitMs: 200,
					startupTimeoutMs: 10_000,
					// A file past this is never opened, which is how lsp_diagnostics meets a not_opened file.
					maxFileSizeBytes: 4096,
				},
			],
		}),
	);
	ctx = { cwd: workspace, hasUI: false } as unknown as ExtensionContext;
	handlers = new Map();
	tools = new Map();
	lspExtension({
		on: (name: string, fn: Handler) => handlers.set(name, fn),
		registerTool: (tool: { name: string } & Tool) => tools.set(tool.name, tool),
		registerMessageRenderer: () => {},
		getSettings: () => ({}),
	} as unknown as ExtensionAPI);
	return handlers.get("session_start")?.({}, ctx);
}

const write = (name: string, text: string) => writeFileSync(path.join(workspace, name), text);
const afterWrite = async (name: string, tool = "write") =>
	JSON.stringify(
		await handlers.get("tool_result")?.(
			{
				toolName: tool,
				isError: false,
				input: { path: path.join(workspace, name) },
				content: [{ type: "text", text: "ok" }],
			},
			ctx,
		),
	);
const call = async (name: string, params: Record<string, unknown>) =>
	((await tools.get(name)?.execute("id", params, undefined, undefined, ctx)) as { content: { text: string }[] })
		.content[0]?.text ?? "";

afterEach(async () => {
	await handlers?.get("session_shutdown")?.({}, ctx);
	for (const [key, value] of [
		[ENV_AGENT_DIR, saved.agentDir],
		["NYCODE_EXP_LSP_V2", saved.flag],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

describe("pure helpers", () => {
	it("names every verdict that is not a plain result", () => {
		expect(verdictLine({ kind: "clean" }, "f")).toBeUndefined();
		expect(verdictLine({ kind: "errors", count: 2 }, "f")).toBeUndefined();
		expect(verdictLine({ kind: "cold", server: "ts" }, "f")).toContain("verdict=cold");
		expect(verdictLine({ kind: "no_server" }, "f")).toContain("verdict=no_server");
		expect(verdictLine({ kind: "not_opened", server: "ts" }, "f")).toContain("verdict=not_opened");
		expect(verdictLine({ kind: "degraded", budgetMs: 4000 }, "f")).toContain("4000ms");
		expect(verdictLine({ kind: "failed", server: "ts", message: "boom" }, "f")).toContain("boom");
	});

	it("bounds the wait and keeps one late advisory per file", async () => {
		expect(await withWallBudget(Promise.resolve(1), 50)).toEqual({ kind: "done", value: 1 });
		expect(await withWallBudget(new Promise(() => {}), 10)).toEqual({ kind: "late" });
		const queue = new LateAdvisoryQueue();
		expect(queue.drain()).toBeUndefined();
		queue.add("a", "old");
		queue.add("a", "new");
		queue.add("b", "  ");
		expect(queue.drain()).toBe("new");
		expect(queue.drain()).toBeUndefined();
	});

	it("finds open files importing the edited one, at most eight", () => {
		const docs = [
			{ file: "/w/b.ts", text: 'import { a } from "./a";' },
			{ file: "/w/c.ts", text: 'import x from "../other/a";' },
			{ file: "/w/d.ts", text: "const nothing = 1;" },
			...Array.from({ length: 10 }, (_, i) => ({ file: `/w/m${i}.ts`, text: 'export * from "./a.ts";' })),
		];
		const deps = dependentsOf("/w/a.ts", docs);
		expect(deps[0]).toBe("/w/b.ts");
		expect(deps).not.toContain("/w/c.ts");
		expect(deps).toHaveLength(MAX_CASCADE_FILES);
	});

	it("applies edits back to front and formats locations and calls", () => {
		const edits = [
			{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: "xyz" },
			{ range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } }, newText: "Q" },
		];
		expect(applyTextEdits("abc d\nefg", edits)).toBe("xyz d\neQg");
		const uri = pathToFileURL("/w/a.ts").href;
		const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } };
		expect(formatLocations([{ uri, range }, { targetUri: uri, targetSelectionRange: range }, 7], "/w")).toBe(
			"a.ts:2:3\na.ts:2:3",
		);
		expect(formatLocations(null, "/w")).toBe("No locations found");
		expect(formatCalls([{ from: { name: "f", uri, selectionRange: range } }, 1], "/w", "incoming")).toBe(
			"f a.ts:2:3",
		);
		expect(formatCalls([], "/w", "outgoing")).toBe("No outgoing calls found");
	});

	it("refuses edits that create files, change nothing or touch protected files", () => {
		expect(planWorkspaceEdit(null, "/w")).toMatchObject({ kind: "refused" });
		expect(planWorkspaceEdit({ documentChanges: [{ kind: "create", uri: "file:///w/x" }] }, "/w")).toMatchObject({
			reason: "the edit creates, renames or deletes files",
		});
		expect(planWorkspaceEdit({ changes: {} }, "/w")).toMatchObject({ reason: "the edit changes nothing" });
		expect(planWorkspaceEdit({ changes: { "file:///w/.env": [] } }, "/w")).toMatchObject({ kind: "refused" });
		expect(planWorkspaceEdit({ changes: { "not a uri": [] } }, "/w")).toMatchObject({ kind: "refused" });
	});
});

describe("diagnostics with lspV2", () => {
	beforeEach(() => load());

	// Since main's #465, lsp_diagnostics opens and syncs a file itself, so not_opened is left for a file it may not
	// open (over maxFileSizeBytes) and a never-edited small file reads as the server's answer.
	it("says cold instead of clean when the server did not publish, and not_opened/no_server for lsp_diagnostics", async () => {
		write("quiet.txt", "SILENT\n");
		expect(await afterWrite("quiet.txt")).toContain("verdict=cold");
		write("other.txt", `${"x".repeat(5000)}\n`);
		expect(await call("lsp_diagnostics", { path: "other.txt" })).toContain("verdict=not_opened");
		expect(await call("lsp_diagnostics", { path: "x.md" })).toContain("verdict=no_server");
		expect(await call("lsp_diagnostics", { path: "quiet.txt" })).toContain("verdict=cold");
	});

	it("reports errors of open files that import the edited one", async () => {
		write("dep.txt", 'BAD import "./base";\n');
		await afterWrite("dep.txt");
		write("base.txt", "fine\n");
		const out = await afterWrite("base.txt");
		expect(out).toContain("dependent of base.txt");
		expect(out).toContain("bad token");
	});

	it("registers the navigation and refactoring tools", () => {
		for (const name of [
			"lsp_rename",
			"lsp_code_action",
			"lsp_implementation",
			"lsp_type_definition",
			"lsp_call_hierarchy",
		])
			expect(tools.has(name)).toBe(true);
	});

	it("navigates, renames (dry run, applied, refused outside) and applies a code action", async () => {
		write("a.txt", "abc rest\n");
		const pos = { path: "a.txt", line: 0, character: 0 };
		expect(await call("lsp_implementation", pos)).toBe("a.txt:1:1");
		expect(await call("lsp_type_definition", pos)).toBe("a.txt:1:1");
		expect(await call("lsp_call_hierarchy", { ...pos, direction: "incoming" })).toBe("caller a.txt:1:1");
		expect(await call("lsp_call_hierarchy", { ...pos, direction: "outgoing" })).toBe("callee a.txt:1:1");
		expect(await call("lsp_rename", { ...pos, newName: "xyz", dryRun: true })).toBe('a.txt:1:1: "abc" -> "xyz"');
		expect(readFileSync(path.join(workspace, "a.txt"), "utf8")).toBe("abc rest\n");
		expect(await call("lsp_rename", { ...pos, newName: "xyz" })).toContain("Applied 1 edit(s) in 1 file(s): a.txt");
		expect(readFileSync(path.join(workspace, "a.txt"), "utf8")).toBe("xyz rest\n");
		expect(await call("lsp_rename", { ...pos, newName: "escape" })).toContain("outside the workspace");
		expect(await call("lsp_code_action", pos)).toBe("0. Fix it [quickfix]\n1. Run server");
		expect(await call("lsp_code_action", { ...pos, apply: 1 })).toContain("runs a server command");
		expect(await call("lsp_code_action", { ...pos, apply: 5 })).toContain("No code action 5");
		expect(await call("lsp_code_action", { ...pos, apply: 0 })).toContain("Applied 1 edit(s)");
		expect(readFileSync(path.join(workspace, "a.txt"), "utf8")).toBe("OK! rest\n");
		expect(await call("lsp_rename", { path: "x.md", line: 0, character: 0, newName: "y" })).toContain(
			"No matching LSP server",
		);
	});
});

describe("wall budget with lspV2", () => {
	it("answers degraded within the budget and delivers the late diagnostics with the next tool result", async () => {
		await load(true);
		write("bad.txt", "BAD\n");
		expect(await afterWrite("bad.txt")).toContain("verdict=degraded");
		await new Promise((resolve) => setTimeout(resolve, 1500));
		expect(await afterWrite("unrelated.md", "read")).toContain("LSP diagnostics (late)");
	}, 15_000);

	it("handles malformed non-array codeAction and prepareCallHierarchy responses and non-integer apply indices", async () => {
		const registered = new Map<string, Tool>();
		const fakeApi = {
			registerTool: (tool: { name: string } & Tool) => registered.set(tool.name, tool),
		} as unknown as ExtensionAPI;
		const testCtx = { cwd: "/ws", hasUI: false } as unknown as ExtensionContext;
		const posSchema = Type.Object({
			path: Type.String(),
			line: Type.Number(),
			character: Type.Number(),
		});
		registerLspActions(
			fakeApi,
			{
				ensureDocumentForTool: async () => ({
					file: "/ws/a.ts",
					text: "const x = 1;",
					match: { root: "/ws" },
					client: {
						request: async <R>(method: string): Promise<R> =>
							(method === "textDocument/codeAction" ? { unexpected: true } : "not-an-array") as unknown as R,
					},
				}),
			},
			posSchema,
			(_t, p) => p.character,
		);
		const run = async (name: string, params: Record<string, unknown>) =>
			(
				(await registered.get(name)?.execute("id", params, undefined, undefined, testCtx)) as {
					content: { text: string }[];
				}
			).content[0]?.text ?? "";
		expect(await run("lsp_code_action", { path: "a.ts", line: 0, character: 0 })).toBe(
			"No code actions at that position",
		);
		expect(await run("lsp_code_action", { path: "a.ts", line: 0, character: 0, apply: 1.5 })).toContain(
			"No code action 1.5",
		);
		expect(await run("lsp_call_hierarchy", { path: "a.ts", line: 0, character: 0, direction: "incoming" })).toBe(
			"No function at that position",
		);
	});
});
