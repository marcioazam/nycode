import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_TOOL_MAP, claudeToolName } from "../../../../src/core/permissions/rules/claude-tool-names.ts";
import { fileToolTarget } from "../../../../src/core/permissions/rules/tool-target.ts";
import { createFindTool } from "../../../../src/core/tools/search/find.ts";
import { createGrepTool } from "../../../../src/core/tools/search/grep.ts";
import notebookEditExtension, { applyNotebookEdit } from "../../../../src/extensions/notebook-edit/index.ts";
import {
	isAutonomousTaskTrackingModel,
	readTodoMode,
	shouldExposeTodoTool,
} from "../../../../src/extensions/todo/model-gate.ts";
import { registerStaleReminder } from "../../../../src/extensions/todo/stale-reminder.ts";

describe("Finding 35: grep, find, notebook_edit, and adaptive todo gating", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-finding35-"));
	});

	afterEach(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("grep supports outputMode (files_with_matches, count), multiline, type, asymmetric context, offset, and excludes .git/", async () => {
		fs.mkdirSync(path.join(tmpDir, ".git"), { recursive: true });
		fs.writeFileSync(path.join(tmpDir, ".git", "config"), "needle_token = 1\n", "utf8");
		fs.writeFileSync(
			path.join(tmpDir, "a.ts"),
			"line1\nline2\nneedle_token alpha\nline4\nline5\nneedle_token beta\nline7\n",
			"utf8",
		);
		fs.writeFileSync(path.join(tmpDir, "b.py"), "start_block\n  inner_value\nneedle_token py\n", "utf8");

		const grep = createGrepTool(tmpDir);

		const filesOnly = await grep.execute("g1", { pattern: "needle_token", outputMode: "files_with_matches" });
		const filesText = (filesOnly.content[0] as { text: string }).text;
		expect(filesText).toContain("a.ts");
		expect(filesText).toContain("b.py");
		expect(filesText).not.toContain(".git");

		const countMode = await grep.execute("g2", { pattern: "needle_token", outputMode: "count" });
		const countText = (countMode.content[0] as { text: string }).text;
		expect(countText).toContain("a.ts:2");
		expect(countText).toContain("b.py:1");

		const tsOnly = await grep.execute("g3", {
			pattern: "needle_token",
			type: "ts",
			outputMode: "files_with_matches",
		});
		expect((tsOnly.content[0] as { text: string }).text.trim()).toBe("a.ts");

		const multi = await grep.execute("g4", { pattern: "start_block.*inner_value", multiline: true });
		expect((multi.content[0] as { text: string }).text).toContain("b.py:1:");

		const asym = await grep.execute("g5", {
			pattern: "needle_token alpha",
			beforeContext: 1,
			afterContext: 2,
		});
		const asymText = (asym.content[0] as { text: string }).text;
		expect(asymText).toContain("a.ts-2- line2");
		expect(asymText).toContain("a.ts:3: needle_token alpha");
		expect(asymText).toContain("a.ts-4- line4");
		expect(asymText).toContain("a.ts-5- line5");
		expect(asymText).not.toContain("a.ts-1- line1");

		const paged = await grep.execute("g6", { pattern: "needle_token", path: "a.ts", offset: 1, limit: 1 });
		const pagedText = (paged.content[0] as { text: string }).text;
		expect(pagedText).toContain("needle_token beta");
		expect(pagedText).not.toContain("needle_token alpha");
	});

	it("find excludes .git, sorts by mtimeMs descending, and supports offset + limit", async () => {
		fs.mkdirSync(path.join(tmpDir, ".git"), { recursive: true });
		fs.writeFileSync(path.join(tmpDir, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
		const fOld = path.join(tmpDir, "old.txt");
		const fMid = path.join(tmpDir, "mid.txt");
		const fNew = path.join(tmpDir, "new.txt");
		fs.writeFileSync(fOld, "old", "utf8");
		fs.writeFileSync(fMid, "mid", "utf8");
		fs.writeFileSync(fNew, "new", "utf8");
		const now = Date.now() / 1000;
		fs.utimesSync(fOld, now - 300, now - 300);
		fs.utimesSync(fMid, now - 100, now - 100);
		fs.utimesSync(fNew, now - 10, now - 10);

		const find = createFindTool(tmpDir);
		const all = await find.execute("f1", { pattern: "*" });
		const allLines = (all.content[0] as { text: string }).text.split("\n");
		expect(allLines).toEqual(["new.txt", "mid.txt", "old.txt"]);
		expect(allLines.some((l) => l.includes(".git"))).toBe(false);

		const paged = await find.execute("f2", { pattern: "*.txt", offset: 1, limit: 1 });
		expect((paged.content[0] as { text: string }).text.split("\n")[0]).toBe("mid.txt");
	});

	it("notebook_edit edits cells atomically, preserves metadata/style, resets code outputs, and auto-activates on .ipynb read", async () => {
		expect(claudeToolName("notebook_edit")).toBe("NotebookEdit");
		expect(CLAUDE_TOOL_MAP.notebookedit).toBe("notebook_edit");
		expect(claudeToolName("skill")).toBe("Skill");
		expect(fileToolTarget({ toolName: "notebook_edit", input: { notebook_path: "nb.ipynb" } })).toBe("nb.ipynb");

		const nbPath = path.join(tmpDir, "demo.ipynb");
		const initial = {
			cells: [
				{
					id: "c-code-1",
					cell_type: "code",
					execution_count: 7,
					metadata: { tags: ["keep"] },
					outputs: [{ output_type: "stream", text: ["old\n"] }],
					source: ["x = 1\n", "print(x)"],
				},
			],
			metadata: { kernelspec: { name: "python3" } },
			nbformat: 4,
			nbformat_minor: 5,
		};
		fs.writeFileSync(nbPath, `${JSON.stringify(initial, null, 2)}\n`, "utf8");

		// Replace code cell -> resets outputs and execution_count, preserves array source & metadata.
		await applyNotebookEdit({ notebook_path: nbPath, cell_id: "c-code-1", new_source: "x = 2\nprint(x)" }, tmpDir);
		let doc = JSON.parse(fs.readFileSync(nbPath, "utf8"));
		expect(doc.nbformat).toBe(4);
		expect(doc.metadata.kernelspec.name).toBe("python3");
		expect(doc.cells[0].source).toEqual(["x = 2\n", "print(x)"]);
		expect(doc.cells[0].outputs).toEqual([]);
		expect(doc.cells[0].execution_count).toBeNull();
		expect(doc.cells[0].metadata.tags).toEqual(["keep"]);

		// Insert markdown cell after c-code-1.
		await applyNotebookEdit(
			{
				notebook_path: nbPath,
				cell_id: "c-code-1",
				edit_mode: "insert",
				cell_type: "markdown",
				new_source: "# Heading",
			},
			tmpDir,
		);
		doc = JSON.parse(fs.readFileSync(nbPath, "utf8"));
		expect(doc.cells).toHaveLength(2);
		expect(doc.cells[1].cell_type).toBe("markdown");
		expect(doc.cells[1].source).toEqual(["# Heading"]);
		expect(doc.cells[1].outputs).toBeUndefined();

		// Delete cell 0.
		await applyNotebookEdit({ notebook_path: nbPath, cell_number: 0, edit_mode: "delete" }, tmpDir);
		doc = JSON.parse(fs.readFileSync(nbPath, "utf8"));
		expect(doc.cells).toHaveLength(1);
		expect(doc.cells[0].cell_type).toBe("markdown");

		// Reject non-ipynb and oversized cell.
		await expect(applyNotebookEdit({ notebook_path: "a.py", new_source: "x" }, tmpDir)).rejects.toThrow(/\.ipynb/);
		await expect(
			applyNotebookEdit({ notebook_path: nbPath, cell_number: 0, new_source: "a".repeat(260 * 1024) }, tmpDir),
		).rejects.toThrow(/maximum size/);

		// Extension registers with exposure: "deferred" and auto-activates when read touches .ipynb.
		let registered: { name: string; exposure: string } | undefined;
		let toolResultHandler:
			| ((ev: { toolName: string; input: object; content: []; isError: boolean }) => void)
			| undefined;
		let activeTools = ["read", "bash"];
		notebookEditExtension({
			registerTool: (t: NonNullable<typeof registered>) => {
				registered = t;
			},
			on: (ev: string, fn: NonNullable<typeof toolResultHandler>) => {
				if (ev === "tool_result") toolResultHandler = fn;
			},
			getActiveTools: () => activeTools,
			setActiveTools: (next: string[]) => {
				activeTools = next;
			},
		} as never); // a partial ExtensionAPI: the extension registers its tool and one handler
		expect(registered?.name).toBe("notebook_edit");
		expect(registered?.exposure).toBe("deferred");
		expect(activeTools).not.toContain("notebook_edit");

		toolResultHandler?.({ toolName: "read", input: { path: "demo.ipynb" }, content: [], isError: false });
		expect(activeTools).toContain("notebook_edit");
	});

	it("gates todo adaptively on Gen 5+ models while keeping pre-5/undefined models and plan execution active", () => {
		expect(isAutonomousTaskTrackingModel("claude-sonnet-5-5")).toBe(true);
		expect(isAutonomousTaskTrackingModel("claude-opus-5-5")).toBe(true);
		expect(isAutonomousTaskTrackingModel("claude-opus-4-8")).toBe(true);
		expect(isAutonomousTaskTrackingModel("gpt-5-codex")).toBe(true);
		expect(isAutonomousTaskTrackingModel("gemini-3-pro")).toBe(true);

		expect(isAutonomousTaskTrackingModel(undefined)).toBe(false);
		expect(isAutonomousTaskTrackingModel("claude-sonnet-4-5")).toBe(false);
		expect(isAutonomousTaskTrackingModel("claude-sonnet-4-6")).toBe(false);
		expect(isAutonomousTaskTrackingModel("claude-haiku-4-5")).toBe(false);
		expect(isAutonomousTaskTrackingModel("mock-model")).toBe(false);

		expect(shouldExposeTodoTool({ mode: "auto", modelId: "claude-sonnet-5-5", planExecuting: false, env: {} })).toBe(
			false,
		);
		expect(shouldExposeTodoTool({ mode: "auto", modelId: "claude-sonnet-5-5", planExecuting: true, env: {} })).toBe(
			true,
		);
		expect(shouldExposeTodoTool({ mode: "auto", planExecuting: false, env: {} })).toBe(true);
		expect(
			shouldExposeTodoTool({ mode: "always", modelId: "claude-sonnet-5-5", planExecuting: false, env: {} }),
		).toBe(true);
		expect(
			shouldExposeTodoTool({
				mode: "auto",
				modelId: "claude-sonnet-5-5",
				planExecuting: false,
				env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
			}),
		).toBe(true);
		expect(readTodoMode({ todo: { mode: "off" } }, {})).toBe("off");
		expect(readTodoMode({}, { NYCODE_TODO_MODE: "always" })).toBe("always");
		expect(readTodoMode({}, {})).toBe("auto");

		// Stale reminder must not fire when `todo` is not in active tools.
		let staleHandler:
			| ((
					ev: { toolName: string; input: object; content: object[] },
					ctx: { hasUI: boolean; cwd: string },
			  ) => unknown)
			| undefined;
		const setItems = registerStaleReminder(
			{
				on: (ev: string, fn: NonNullable<typeof staleHandler>) => {
					if (ev === "tool_result") staleHandler = fn;
				},
				getSettings: () => ({}),
				getActiveTools: () => ["read", "bash"],
			} as never,
			() => true,
			() => false,
		);
		setItems([{ id: 1, text: "open task", status: "pending" }]);
		for (let i = 0; i < 15; i++) {
			const res = staleHandler?.(
				{ toolName: "bash", input: {}, content: [{ type: "text", text: "ok" }] },
				{ hasUI: true, cwd: tmpDir },
			);
			expect(res).toBeUndefined();
		}
	});
});
