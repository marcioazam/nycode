import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "vitest";
import type { SingleResult } from "../../../../src/extensions/subagent/core/types.ts";
import {
	buildCappedRunSummary,
	formatToolCall as formatLegacyToolCall,
	formatUsageStats,
} from "../../../../src/extensions/subagent/render/render.ts";
import {
	renderChainCall,
	renderChainResult,
	renderParallelCall,
	renderParallelResult,
	renderSingleCall,
	renderSingleResult,
} from "../../../../src/extensions/subagent/render/render-result.ts";
import { renderSubagentCall } from "../../../../src/extensions/subagent/transcript/call.ts";
import {
	formatToolCall as formatTranscriptToolCall,
	previewLine,
	resultStats,
	taskTitle,
	toolLine,
	toolParts,
} from "../../../../src/extensions/subagent/transcript/format.ts";
import { renderSubagentResult } from "../../../../src/extensions/subagent/transcript/index.ts";
import { Wrapped } from "../../../../src/extensions/subagent/transcript/layout.ts";
import { type Entry, renderSingle, renderTree } from "../../../../src/extensions/subagent/transcript/result.ts";
import type { Theme } from "../../../../src/modes/interactive/theme/theme.ts";

const tagTheme = {
	fg: (role: string, text: string) => `<${role}>${text}</${role}>`,
	bold: (text: string) => `*${text}*`,
} as unknown as Theme;

const mdTheme = new Proxy({} as Parameters<typeof renderSingleResult>[3] & object, {
	get: () => (t: string) => t,
});

const HAS_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

function assertClean(lines: readonly string[], label: string): void {
	for (const line of lines) {
		assert.equal(HAS_CONTROL.test(line), false, `${label}: control byte in ${JSON.stringify(line)}`);
	}
}

function poisonedResult(over: Partial<SingleResult> = {}): SingleResult {
	return {
		agent: "worker\x1b]0;pwn\x07",
		agentSource: "project",
		task: "inspect \x1b[2J\x1b]52;c;QQ==\x07repo",
		exitCode: 1,
		stopReason: "error",
		errorMessage: "failed \x1b[31m\x1b]52;c;AA==\x07\x9b2Jhere",
		stderr: "stderr \x1bP1$r\x1b\\\x07boom",
		model: "fake\x1b[2Jmodel",
		messages: [
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "tc1",
						name: "bash",
						arguments: { command: "echo \x1b]52;c;BB==\x07\x1b[2Jhi" },
					},
					{
						type: "text",
						text: "output \x1b[2J\x1b]0;title\x07\x1bPbad\x1b\\\x9b31mclean",
					},
				],
			} as unknown as SingleResult["messages"][number],
		],
		usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.01, contextTokens: 15, turns: 1 },
		...over,
	};
}

// S02R0-019: render-result.ts sanitizes calls and single/chain/parallel results
test("S02R0-019: render-result call formatters strip terminal control sequences while keeping theme styling", () => {
	const single = renderSingleCall("agent\x1b[2J", "task \x1b]52;c;QQ==\x07ok", "project", tagTheme).render(120);
	const chain = renderChainCall([{ agent: "step\x1b]0;t\x07", task: "do \x1b[31mwork\x07" }], "user", tagTheme).render(
		120,
	);
	const parallel = renderParallelCall(
		[{ agent: "par\x9b2J", task: "run \x1bPdcs\x1b\\job" }],
		"both",
		tagTheme,
	).render(120);

	assertClean(single, "renderSingleCall");
	assertClean(chain, "renderChainCall");
	assertClean(parallel, "renderParallelCall");
	assert.ok(single.join("\n").includes("agent") && single.join("\n").includes("task ok"));
	assert.ok(single.join("\n").includes("<accent>"));
	assert.ok(!single.join("\n").includes("QQ=="));
});

test("S02R0-019: renderSingleResult, renderChainResult and renderParallelResult strip control sequences", () => {
	const failed = poisonedResult();
	const ok = poisonedResult({ exitCode: 0, stopReason: undefined, errorMessage: undefined, step: 1 });

	for (const expanded of [false, true]) {
		const sFail = renderSingleResult(failed, expanded, tagTheme, mdTheme).render(120);
		const sOk = renderSingleResult(ok, expanded, tagTheme, mdTheme).render(120);
		const cOut = renderChainResult([ok, { ...failed, step: 2 }], expanded, tagTheme, mdTheme).render(120);
		const pOut = renderParallelResult([ok, failed], expanded, tagTheme, mdTheme).render(120);

		assertClean(sFail, `renderSingleResult(failed, expanded=${expanded})`);
		assertClean(sOk, `renderSingleResult(ok, expanded=${expanded})`);
		assertClean(cOut, `renderChainResult(expanded=${expanded})`);
		assertClean(pOut, `renderParallelResult(expanded=${expanded})`);

		const all = [...sFail, ...sOk, ...cOut, ...pOut].join("\n");
		assert.ok(!all.includes("QQ==") && !all.includes("AA==") && !all.includes("BB=="), all);
		assert.ok(all.includes("worker") && all.includes("output clean"), all);
	}
});

// S02R3-9: transcript/result.ts sanitizes single and tree rendering (running, done, failed, expanded)
test("S02R3-9: transcript/result renderSingle and renderTree strip OSC/CSI/DCS/C1/C0 while preserving printable text", () => {
	const running = poisonedResult({ exitCode: -1, stopReason: undefined, errorMessage: undefined });
	const done = poisonedResult({ exitCode: 0, stopReason: undefined, errorMessage: undefined });
	const failed = poisonedResult();

	const entries: Entry[] = [
		{ r: running, state: "running", title: "step \x1b]52;c;CC==\x07run", step: 1 },
		{ r: done, state: "done", title: "step \x1b[2Jdone", step: 2 },
		{ r: failed, state: "failed", title: "step \x1bPdcs\x1b\\fail", step: 3 },
	];

	for (const expanded of [false, true]) {
		for (const e of entries) {
			const sLines = renderSingle(e, expanded, tagTheme, mdTheme).render(120);
			assertClean(sLines, `renderSingle(${e.state}, expanded=${expanded})`);
		}
		const chainLines = renderTree("chain", entries, expanded, tagTheme, mdTheme).render(120);
		const parLines = renderTree("parallel", entries, expanded, tagTheme, mdTheme).render(120);
		assertClean(chainLines, `renderTree(chain, expanded=${expanded})`);
		assertClean(parLines, `renderTree(parallel, expanded=${expanded})`);

		const joined = [...chainLines, ...parLines].join("\n");
		assert.ok(joined.includes("worker"), joined);
		assert.ok(joined.includes("output clean"), joined);
		assert.ok(joined.includes("failed here"), joined);
		assert.ok(joined.includes("echo hi"), joined);
		assert.ok(
			!joined.includes("QQ==") && !joined.includes("AA==") && !joined.includes("BB==") && !joined.includes("CC=="),
			joined,
		);
	}
});

// H-043: direct helpers in render/render.ts, transcript/format.ts, transcript/call.ts and transcript/index.ts
test("H-043: render/render.ts formatters strip OSC/CSI/DCS/C1/C0 from model, tool args and capped summary", () => {
	const stats = formatUsageStats(
		{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.01, turns: 1 },
		"claude\x1b]52;c;QQ==\x07\x1b[2J-sonnet",
	);
	assertClean([stats], "formatUsageStats");
	assert.ok(stats.includes("claude-sonnet") && !stats.includes("QQ=="), stats);

	const toolSamples: Array<[string, Record<string, unknown>, string]> = [
		["bash", { command: "echo \x1b]52;c;QQ==\x07\x1b[2Jhi" }, "echo hi"],
		["read", { path: "/tmp/\x1b]0;pwn\x07a.ts", offset: 1, limit: 5 }, "/tmp/a.ts"],
		["write", { file_path: "/tmp/\x9b2Jb.ts", content: "a\nb" }, "/tmp/b.ts"],
		["edit", { path: "/tmp/\x1bPdcs\x1b\\c.ts" }, "/tmp/c.ts"],
		["ls", { path: "src/\x07dir" }, "src/dir"],
		["find", { pattern: "*.\x1b[31mts", path: "src/\x1b]0;t\x07sub" }, "*.ts"],
		["grep", { pattern: "foo\x1b]52;c;AA==\x07bar", path: "src/\x9b2Jsub" }, "/foobar/"],
		["custom\x1b]0;pwn\x07_tool", { q: "x\x9b2J\x9d0;spoof\x9cy" }, "custom_tool"],
	];
	for (const [name, args, expected] of toolSamples) {
		const out = formatLegacyToolCall(name, args, tagTheme.fg);
		assertClean([out], `render.formatToolCall(${name})`);
		assert.ok(out.includes(expected), `${name}: ${out}`);
		assert.ok(!out.includes("QQ==") && !out.includes("AA==") && !out.includes("pwn") && !out.includes("spoof"), out);
	}

	const summary = buildCappedRunSummary([{ name: "bash\x1b]0;pwn\x07", args: '{"cmd":"hi\x9b2J"}' }], {
		lastTextBeforeActions: true,
		transcriptPath: "/tmp/\x1b]52;c;QQ==\x07log.jsonl",
	});
	assertClean(summary.split("\n"), "buildCappedRunSummary");
	assert.ok(summary.includes("/tmp/log.jsonl") && !summary.includes("QQ==") && !summary.includes("pwn"), summary);
});

test("H-043: transcript/format.ts, call.ts and index.ts strip terminal control sequences from titles, previews, tool lines and calls", () => {
	const title = taskTitle("Inspect \x1b]52;c;QQ==\x07\x1b[2Jthe repo\nmore", "fb\x07");
	const fallbackTitle = taskTitle("", "agent\x1b]0;pwn\x07-x");
	const preview = previewLine("status: complete\n\n## **Result \x1b]52;c;AA==\x07\x9b2Jok**");
	assertClean([title, fallbackTitle, preview], "taskTitle/previewLine");
	assert.equal(title, "Inspect the repo");
	assert.equal(fallbackTitle, "agent-x");
	assert.equal(preview, "Result ok");

	const samples: Array<[string, Record<string, unknown>, string]> = [
		["bash", { command: "echo \x1b]52;c;BB==\x07hi\nrm -rf /" }, "Bash echo hi"],
		["read", { path: "/tmp/\x1b]0;pwn\x07r.ts", offset: 2, limit: 3 }, "Read /tmp/r.ts:2-4"],
		["write", { path: "/tmp/\x9b2Jw.ts", content: "1\n2" }, "Write /tmp/w.ts (2 lines)"],
		["edit", { file_path: "/tmp/\x1bPdcs\x1b\\e.ts" }, "Edit /tmp/e.ts"],
		["ls", { path: "dir\x07a" }, "Ls dira"],
		["find", { pattern: "*\x1b[2J.md", path: "docs\x1b]0;pwn\x07" }, "Find *.md in docs"],
		["grep", { pattern: "pat\x1b]52;c;CC==\x07tern", path: "src\x9b2J" }, "Grep /pattern/ in src"],
		["mcp\x1b]0;pwn\x07_call", { k: "v\x9b2J\x9d0;spoof\x9cw" }, 'mcp_call {"k":"vw"}'],
	];
	for (const [name, args, expected] of samples) {
		const parts = toolParts(name, args);
		const line = toolLine(name, args);
		const colored = formatTranscriptToolCall(name, args, tagTheme.fg);
		assertClean([parts.verb, parts.arg, line, colored], `transcript.format(${name})`);
		assert.equal(line, expected);
	}

	const callBox = renderSubagentCall(
		{ agent: "worker\x1b]52;c;DD==\x07\x1b[2J", task: "Check \x1b]0;pwn\x07files", agentScope: "user" },
		tagTheme,
	).render(120);
	assertClean(callBox, "renderSubagentCall");
	assert.ok(callBox.join("\n").includes("<toolTitle>*worker*</toolTitle>  Check files"), callBox.join("\n"));
	assert.ok(!callBox.join("\n").includes("DD==") && !callBox.join("\n").includes("pwn"), callBox.join("\n"));

	const fallbackBox = renderSubagentResult(
		{ content: [{ type: "text", text: "error \x1b]52;c;EE==\x07\x1b[2Jtext" }] },
		{ expanded: false, isPartial: false },
		tagTheme,
		undefined,
		mdTheme,
	).render(120);
	assertClean(fallbackBox, "renderSubagentResult(fallback)");
	assert.ok(fallbackBox.join("\n").includes("error text") && !fallbackBox.join("\n").includes("EE=="));
});

test("transcript/format.ts: readArg ignores non-finite numbers, toolParts handles cyclic args, resultStats handles non-finite timestamps", () => {
	assert.equal(toolLine("read", { path: "a.ts", offset: Number.NaN, limit: 10 }), "Read a.ts");
	assert.equal(toolLine("read", { path: "a.ts", offset: 1, limit: Number.POSITIVE_INFINITY }), "Read a.ts:1-");
	const cyclic: Record<string, unknown> = { a: 1 };
	cyclic.self = cyclic;
	assert.equal(toolParts("custom_tool", cyclic).arg, "[unserializable]");

	const stats = resultStats({
		messages: [
			{ role: "user", content: "a", timestamp: Number.NaN },
			{ role: "user", content: "b", timestamp: 1000 },
			{ role: "user", content: "c", timestamp: Number.POSITIVE_INFINITY },
			{ role: "user", content: "d", timestamp: 4500 },
		],
		usage: { input: 10, output: 5, cost: 0 },
	});
	assert.equal(stats.elapsedMs, 3500);
});

test("transcript/result.ts & layout.ts: handles cyclic/non-object tool args, malformed details, and non-positive Wrapped cap", () => {
	const cyclic: Record<string, unknown> = {};
	cyclic.self = cyclic;
	const protoArgs = JSON.parse('{"__proto__":{"polluted":"yes"},"command":"echo hi"}') as Record<string, unknown>;
	const result: SingleResult = {
		agent: "worker",
		agentSource: "user",
		task: "run",
		exitCode: -1,
		stderr: "",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		messages: [
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "1", name: "bash", arguments: protoArgs },
					{ type: "toolCall", id: "2", name: "custom", arguments: cyclic },
				],
			} as unknown as SingleResult["messages"][number],
		],
	};
	const lines = renderSingle({ r: result, state: "running", title: "run" }, true, tagTheme, mdTheme).render(100);
	assertClean(lines, "renderSingle(cyclic/proto)");
	assert.equal(({} as Record<string, unknown>).polluted, undefined);

	const malformed = renderSubagentResult(
		{ content: [{ type: "text", text: "safe fallback" }], details: { mode: "unknown", results: "bad" } },
		{ expanded: false, isPartial: false },
		tagTheme,
		undefined,
		mdTheme,
	).render(80);
	assert.equal(malformed.join("\n").trim(), "safe fallback");
	assert.deepEqual(new Wrapped("> ", "  ", "hello world", 0, "…").render(40), []);
});

test("property: taskTitle, previewLine, and toolLine never leak terminal control sequences", () => {
	fc.assert(
		fc.property(fc.string(), fc.string(), (a, b) => {
			const out = [taskTitle(a, b), previewLine(a), toolLine(a, { command: b, path: a, pattern: b })];
			for (const line of out) {
				assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(line), false, line);
			}
		}),
		{ numRuns: 100 },
	);
});
