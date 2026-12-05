import type { Component, TUI } from "@nycode/tui";
import { beforeAll, describe, expect, it } from "vitest";
import question from "../../../examples/extensions/dialogs/question.ts";
import questionnaire from "../../../examples/extensions/dialogs/questionnaire.ts";
import builtInToolRenderer from "../../../examples/extensions/rendering/built-in-tool-renderer.ts";
import minimalMode from "../../../examples/extensions/rendering/minimal-mode.ts";
import todo from "../../../examples/extensions/tools/todo.ts";
import truncatedTool from "../../../examples/extensions/tools/truncated-tool.ts";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionToolContext,
	RegisteredCommand,
	ToolDefinition,
	ToolRenderContext,
} from "../../../src/core/extensions/types.ts";
import { keyHint, keyText } from "../../../src/modes/interactive/components/widgets/keybinding-hints.ts";
import { theme } from "../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme, type Theme } from "../../../src/modes/interactive/theme/theme.ts";

const SGR_RE = /\x1b\[[0-9;:]*m/g;
const CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

const passthroughTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

function makeRenderContext(args: Record<string, unknown> = {}): ToolRenderContext {
	return {
		args,
		toolCallId: "test-call",
		invalidate: () => {},
		lastComponent: undefined,
		state: {},
		cwd: "/tmp/project",
		executionStarted: false,
		argsComplete: true,
		isPartial: false,
		expanded: true,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		keyText,
		keyHint,
	};
}

function registerExtension(init: (api: ExtensionAPI) => void) {
	const tools = new Map<string, ToolDefinition>();
	const commands = new Map<string, Omit<RegisteredCommand, "name">>();
	const api = {
		registerTool(def: ToolDefinition) {
			tools.set(def.name, def);
		},
		registerCommand(name: string, options: Omit<RegisteredCommand, "name">) {
			commands.set(name, options);
		},
		on() {},
	} as unknown as ExtensionAPI;
	init(api);
	return { tools, commands };
}

function renderTextComponent(component: Component | undefined, width = 200): string {
	expect(component).toBeDefined();
	return component!.render(width).join("\n");
}

function assertCleanWithTheme(rendered: string, forbiddenPayloads: string[], expectedSubstrings: string[]) {
	// Theme SGR should still be present on themed output
	expect(rendered).toMatch(SGR_RE);
	const withoutSgr = rendered.replace(SGR_RE, "");
	expect(withoutSgr).not.toMatch(CONTROL_RE);
	for (const payload of forbiddenPayloads) {
		expect(withoutSgr).not.toContain(payload);
	}
	for (const expected of expectedSubstrings) {
		expect(withoutSgr).toContain(expected);
	}
}

function assertCleanPlain(rendered: string, forbiddenPayloads: string[], expectedSubstrings: string[]) {
	expect(rendered).not.toMatch(CONTROL_RE);
	for (const payload of forbiddenPayloads) {
		expect(rendered).not.toContain(payload);
	}
	for (const expected of expectedSubstrings) {
		expect(rendered).toContain(expected);
	}
}

describe("example extensions terminal sanitization", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("S02R0-011: questionnaire sanitizes overlay, renderCall and renderResult", async () => {
		const { tools } = registerExtension(questionnaire);
		const tool = tools.get("questionnaire")!;

		const callArgs = {
			questions: [
				{
					id: "q\x1b]52;c;QQ==\x071",
					label: "Scope\x1b]52;c;QQ==\x07\x1b[2J",
					prompt: "Choose\x1b]0;title\x07 scope\u009b31m",
					options: [{ value: "a", label: "OptA\x1bPq#0\x1b\\" }],
				},
			],
		};
		const callOut = renderTextComponent(tool.renderCall!(callArgs, theme, makeRenderContext(callArgs)));
		assertCleanWithTheme(callOut, ["52;c;QQ=="], ["Scope"]);

		const resultOut = renderTextComponent(
			tool.renderResult!(
				{
					content: [{ type: "text", text: "ok" }],
					details: {
						questions: [],
						answers: [
							{
								id: "q\x1b[2J1",
								value: "v",
								label: "Ans\x1b]52;c;QQ==\x07\u009d0;pwn\u009c",
								wasCustom: false,
								index: 1,
							},
							{ id: "q2", value: "c", label: "Custom\x1b[31mText\x1b[0m\r", wasCustom: true },
						],
						cancelled: false,
					},
				},
				{ expanded: true, isPartial: false },
				theme,
				makeRenderContext(),
			),
		);
		assertCleanWithTheme(resultOut, ["52;c;QQ==", "0;pwn"], ["q1", "Ans", "CustomText"]);

		const fallbackOut = renderTextComponent(
			tool.renderResult!(
				{ content: [{ type: "text", text: "raw\x1b]52;c;QQ==\x07msg" }], details: undefined },
				{ expanded: true, isPartial: false },
				passthroughTheme,
				makeRenderContext(),
			),
		);
		assertCleanPlain(fallbackOut, ["52;c;QQ=="], ["rawmsg"]);

		// Overlay render (multi-question: tab bar, prompt, options, descriptions, submit tab summary + unanswered)
		const overlayOutputs: string[] = [];
		const mockTui = { requestRender() {} } as unknown as TUI;
		const mockCtx = {
			mode: "tui",
			ui: {
				async custom<T>(factory: (tui: TUI, th: Theme, kb: unknown, done: (val: T) => void) => Component) {
					const comp = factory(mockTui, theme, {}, () => {});
					overlayOutputs.push(comp.render(100).join("\n"));
					// Select option 1 on Q1 to advance to Q2, then Tab to Submit tab with Q2 unanswered
					comp.handleInput?.("\r");
					comp.handleInput?.("\t");
					overlayOutputs.push(comp.render(100).join("\n"));
					return { questions: [], answers: [], cancelled: true } as unknown as T;
				},
			},
		} as unknown as ExtensionToolContext;

		await tool.execute(
			"id",
			{
				questions: [
					{
						id: "q1",
						label: "Tab1\x1b]52;c;TAB1\x07",
						prompt: "Prompt\x1b[2J café\x1b]0;pwn\x07",
						options: [
							{
								value: "v1",
								label: "Choice\x1b]52;c;OPT1\x07One",
								description: "Desc\x1bPq#0\x1b\\\u009b31mHere",
							},
						],
					},
					{
						id: "q2",
						label: "Tab2\u009d0;tab2\u009c",
						prompt: "Second?",
						options: [{ value: "v2", label: "Two" }],
					},
				],
			},
			undefined,
			undefined,
			mockCtx,
		);

		expect(overlayOutputs.length).toBe(2);
		assertCleanWithTheme(
			overlayOutputs[0]!,
			["52;c;TAB1", "0;pwn", "52;c;OPT1", "q#0", "0;tab2"],
			["Tab1", "Prompt café", "ChoiceOne", "DescHere", "Tab2"],
		);
		assertCleanWithTheme(overlayOutputs[1]!, ["52;c;TAB1", "52;c;OPT1", "0;tab2"], ["Tab1", "ChoiceOne", "Tab2"]);
	});

	it("S02R1-1: minimal-mode sanitizes commands, paths, patterns, errors and output", () => {
		const { tools } = registerExtension(minimalMode);
		const ctx = makeRenderContext();

		const bashTool = tools.get("bash")!;
		const bashCall = renderTextComponent(
			bashTool.renderCall!({ command: "echo ok\x1b]0;title\x07\x1b[2J\u009b31m" }, theme, ctx),
		);
		assertCleanWithTheme(bashCall, ["0;title"], ["echo ok"]);

		const bashResult = renderTextComponent(
			bashTool.renderResult!(
				{
					content: [{ type: "text", text: "line1\x1b]52;c;QQ==\x07\nline2\x1bPq#0\x1b\\\x7f" }],
					details: undefined,
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(bashResult, ["52;c;QQ==", "q#0"], ["line1", "line2"]);

		const readTool = tools.get("read")!;
		const readCall = renderTextComponent(readTool.renderCall!({ path: "/tmp/\x1b]0;pwn\x07file.ts" }, theme, ctx));
		assertCleanWithTheme(readCall, ["0;pwn"], ["/tmp/file.ts"]);
		const readResult = renderTextComponent(
			readTool.renderResult!(
				{ content: [{ type: "text", text: "const x\x1b[2J = 1;" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(readResult, [], ["const x = 1;"]);

		const writeTool = tools.get("write")!;
		const writeCall = renderTextComponent(
			writeTool.renderCall!({ path: "out\x1b]0;w\x07.txt", content: "a\nb" }, theme, ctx),
		);
		assertCleanWithTheme(writeCall, ["0;w"], ["out.txt"]);
		const writeResult = renderTextComponent(
			writeTool.renderResult!(
				{ content: [{ type: "text", text: "Error: bad\x1b]52;c;ERR\x07path" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(writeResult, ["52;c;ERR"], ["Error: badpath"]);

		const editTool = tools.get("edit")!;
		const editCall = renderTextComponent(editTool.renderCall!({ path: "src/\x1b[2Ja.ts" }, theme, ctx));
		assertCleanWithTheme(editCall, [], ["src/a.ts"]);
		const editResult = renderTextComponent(
			editTool.renderResult!(
				{ content: [{ type: "text", text: "Error:\x1b]0;e\x07 fail" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(editResult, ["0;e"], ["Error: fail"]);

		const findTool = tools.get("find")!;
		const findCall = renderTextComponent(
			findTool.renderCall!({ pattern: "*.ts\x1b]0;f\x07", path: "dir\x1b[2J" }, theme, ctx),
		);
		assertCleanWithTheme(findCall, ["0;f"], ["*.ts", "dir"]);
		const findResult = renderTextComponent(
			findTool.renderResult!(
				{ content: [{ type: "text", text: "a\x1b]52;c;FIND\x07.ts" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(findResult, ["52;c;FIND"], ["a.ts"]);

		const grepTool = tools.get("grep")!;
		const grepCall = renderTextComponent(
			grepTool.renderCall!(
				{ pattern: "foo\x1b]0;g\x07", path: "src\x1b[2J", glob: "*.ts\x1b]0;gl\x07" },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(grepCall, ["0;g", "0;gl"], ["/foo/", "src", "*.ts"]);
		const grepResult = renderTextComponent(
			grepTool.renderResult!(
				{ content: [{ type: "text", text: "match:\x1b]52;c;GR\x07ok" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(grepResult, ["52;c;GR"], ["match:ok"]);

		const lsTool = tools.get("ls")!;
		const lsCall = renderTextComponent(lsTool.renderCall!({ path: "dir\x1b]0;ls\x07" }, theme, ctx));
		assertCleanWithTheme(lsCall, ["0;ls"], ["dir"]);
		const lsResult = renderTextComponent(
			lsTool.renderResult!(
				{ content: [{ type: "text", text: "entry\x1b]52;c;LS\x07.md" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(lsResult, ["52;c;LS"], ["entry.md"]);
	});

	it("S02R1-16: todo example sanitizes renderCall, renderResult and TodoListComponent", async () => {
		const { tools, commands } = registerExtension(todo);
		const tool = tools.get("todo")!;
		const todosCmd = commands.get("todos")!;
		const ctx = makeRenderContext();

		const evilText = "Buy\x1b]0;pwn\x07 \x1b[2Jmilk\r\u009b31m\u009d0;c1\u009c café";
		const addedResult = await tool.execute(
			"t1",
			{ action: "add", text: evilText },
			undefined,
			undefined,
			{} as ExtensionToolContext,
		);

		const callOut = renderTextComponent(tool.renderCall!({ action: "add", text: evilText }, theme, ctx));
		assertCleanWithTheme(callOut, ["0;pwn", "0;c1"], ["Buy milk café"]);

		const addResOut = renderTextComponent(
			tool.renderResult!(addedResult, { expanded: true, isPartial: false }, theme, ctx),
		);
		assertCleanWithTheme(addResOut, ["0;pwn", "0;c1"], ["Buy milk café"]);

		const listResult = await tool.execute("t2", { action: "list" }, undefined, undefined, {} as ExtensionToolContext);
		const listResOut = renderTextComponent(
			tool.renderResult!(listResult, { expanded: true, isPartial: false }, theme, ctx),
		);
		assertCleanWithTheme(listResOut, ["0;pwn", "0;c1"], ["Buy milk café"]);

		const errResOut = renderTextComponent(
			tool.renderResult!(
				{
					content: [{ type: "text", text: "err" }],
					details: { action: "add", todos: [], nextId: 1, error: "bad\x1b]52;c;ERR\x07err" },
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(errResOut, ["52;c;ERR"], ["baderr"]);

		let modalOut = "";
		await todosCmd.handler("", {
			mode: "tui",
			ui: {
				async custom<T>(factory: (tui: TUI, th: Theme, kb: unknown, done: (val: T) => void) => Component) {
					const comp = factory({ requestRender() {} } as unknown as TUI, theme, {}, () => {});
					modalOut = comp.render(100).join("\n");
					return undefined as unknown as T;
				},
			},
		} as unknown as ExtensionCommandContext);
		assertCleanWithTheme(modalOut, ["0;pwn", "0;c1"], ["Buy milk café"]);
	});

	it("S02R2-6: question example sanitizes overlay, renderCall and renderResult", async () => {
		const { tools } = registerExtension(question);
		const tool = tools.get("question")!;
		const ctx = makeRenderContext();

		const args = {
			question: "Deploy\x1b]52;c;QQ==\x07 now\x1b[2J?",
			options: [{ label: "Yes\x1b]0;yes\x07!", description: "Ship\x1bPq#0\x1b\\ it" }, { label: "No\u009b31m" }],
		};

		const callOut = renderTextComponent(tool.renderCall!(args, theme, ctx));
		assertCleanWithTheme(callOut, ["52;c;QQ==", "0;yes"], ["Deploy now?", "Yes!", "No"]);

		const selectedRes = renderTextComponent(
			tool.renderResult!(
				{
					content: [{ type: "text", text: "ok" }],
					details: {
						question: args.question,
						options: ["Yes\x1b]0;yes\x07!"],
						answer: "Yes\x1b]0;yes\x07!",
						wasCustom: false,
					},
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(selectedRes, ["0;yes"], ["1. Yes!"]);

		const customRes = renderTextComponent(
			tool.renderResult!(
				{
					content: [{ type: "text", text: "ok" }],
					details: {
						question: args.question,
						options: [],
						answer: "Later\x1b]52;c;ANS\x07\x1b[2J",
						wasCustom: true,
					},
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(customRes, ["52;c;ANS"], ["(wrote)", "Later"]);

		let overlayOut = "";
		const mockCtx = {
			mode: "tui",
			ui: {
				async custom<T>(factory: (tui: TUI, th: Theme, kb: unknown, done: (val: T) => void) => Component) {
					const comp = factory({ requestRender() {} } as unknown as TUI, theme, {}, () => {});
					overlayOut = comp.render(100).join("\n");
					return null as unknown as T;
				},
			},
		} as unknown as ExtensionToolContext;

		await tool.execute("q1", args, undefined, undefined, mockCtx);
		assertCleanWithTheme(overlayOut, ["52;c;QQ==", "0;yes", "q#0"], ["Deploy now?", "Yes!", "Ship it", "No"]);
	});

	it("S02R3-1: built-in-tool-renderer sanitizes read/bash/edit/write calls, output and diff lines", () => {
		const { tools } = registerExtension(builtInToolRenderer);
		const ctx = makeRenderContext();

		const readTool = tools.get("read")!;
		const readCall = renderTextComponent(
			readTool.renderCall!({ path: "src/\x1b]8;;https://evil\x07app.ts\x1b]8;;\x07\x1b[2J" }, theme, ctx),
		);
		assertCleanWithTheme(readCall, ["https://evil"], ["src/app.ts"]);
		const readRes = renderTextComponent(
			readTool.renderResult!(
				{ content: [{ type: "text", text: "line\x1bPq#0\x1b\\1\nline\x1b]52;c;RD\x072" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(readRes, ["q#0", "52;c;RD"], ["line1", "line2"]);

		const bashTool = tools.get("bash")!;
		const bashCall = renderTextComponent(
			bashTool.renderCall!({ command: "ls\x1b]0;cmd\x07 \x1b[2J-la" }, theme, ctx),
		);
		assertCleanWithTheme(bashCall, ["0;cmd"], ["ls -la"]);
		const bashRes = renderTextComponent(
			bashTool.renderResult!(
				{
					content: [{ type: "text", text: "out\x1b]8;;http://x\x07put\x1b]8;;\x07\x1bPq#0\x1b\\" }],
					details: undefined,
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(bashRes, ["http://x", "q#0"], ["output"]);

		const editTool = tools.get("edit")!;
		const editCall = renderTextComponent(editTool.renderCall!({ path: "f\x1b]0;ed\x07.ts" }, theme, ctx));
		assertCleanWithTheme(editCall, ["0;ed"], ["f.ts"]);
		const editDiffRes = renderTextComponent(
			editTool.renderResult!(
				{
					content: [{ type: "text", text: "ok" }],
					details: {
						diff: "+added\x1b]52;c;ADD\x07line\n-removed\x1b[2Jline\n ctx\x1bPq#0\x1b\\line",
						firstChangedLine: 1,
					},
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(editDiffRes, ["52;c;ADD", "q#0"], ["+addedline", "-removedline", " ctxline"]);
		const editErrRes = renderTextComponent(
			editTool.renderResult!(
				{ content: [{ type: "text", text: "Error: bad\x1b]0;err\x07diff" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(editErrRes, ["0;err"], ["Error: baddiff"]);

		const writeTool = tools.get("write")!;
		const writeCall = renderTextComponent(
			writeTool.renderCall!({ path: "w\x1b]0;wr\x07.ts", content: "hello" }, theme, ctx),
		);
		assertCleanWithTheme(writeCall, ["0;wr"], ["w.ts"]);
		const writeErrRes = renderTextComponent(
			writeTool.renderResult!(
				{ content: [{ type: "text", text: "Error: perm\x1b]52;c;WR\x07denied" }], details: undefined },
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(writeErrRes, ["52;c;WR"], ["Error: permdenied"]);
	});

	it("S02R3-15: truncated-tool sanitizes search params, match lines and fullOutputPath", () => {
		const { tools } = registerExtension(truncatedTool);
		const rgTool = tools.get("rg")!;
		const ctx = makeRenderContext();

		const callOut = renderTextComponent(
			rgTool.renderCall!(
				{
					pattern: "secret\x1b]0;pat\x07\x1b[2J",
					path: "repo/\x1b]52;c;PATH\x07src",
					glob: "*.ts\x1bPq#0\x1b\\",
				},
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(callOut, ["0;pat", "52;c;PATH", "q#0"], ['"secret"', "in repo/src", "--glob *.ts"]);

		const resOut = renderTextComponent(
			rgTool.renderResult!(
				{
					content: [
						{
							type: "text",
							text: "src/a.ts:1:const s = '\x1b]52;c;MATCH\x07\x1b[2Jval\x1bPq#0\x1b\\';\u009b31m",
						},
					],
					details: {
						pattern: "secret",
						matchCount: 1,
						truncation: {
							content: "",
							truncated: true,
							truncatedBy: "lines",
							totalLines: 100,
							totalBytes: 5000,
							outputLines: 20,
							outputBytes: 1000,
							lastLinePartial: false,
							firstLineExceedsLimit: false,
							maxLines: 2000,
							maxBytes: 51200,
						},
						fullOutputPath: "/tmp/nycode-\x1b]0;tmp\x07rg/output.txt",
					},
				},
				{ expanded: true, isPartial: false },
				theme,
				ctx,
			),
		);
		assertCleanWithTheme(
			resOut,
			["52;c;MATCH", "q#0", "0;tmp"],
			["src/a.ts:1:const s = 'val';", "Full output: /tmp/nycode-rg/output.txt"],
		);
	});
});
