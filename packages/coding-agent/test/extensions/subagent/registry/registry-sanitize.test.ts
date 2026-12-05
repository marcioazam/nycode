import assert from "node:assert/strict";
import { test } from "vitest";
import { agentsListText, tasksStatusText } from "../../../../src/extensions/subagent/registry/registry-text.ts";

const HAS_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

// S02R3-11: /tasks fallback and /agents listings strip terminal control sequences
test("S02R3-11: tasksStatusText strips OSC, CSI, DCS, C1 and C0 from id, agent, task, output and stderr", () => {
	const text = tasksStatusText([
		{
			id: "run\x1b[2J-1",
			agent: "scout\x1b]0;pwn\x07",
			task: "scan \x1b]52;c;QQ==\x07repo\r\nmore",
			state: "done",
			turns: 2,
			output: "first\nfinal \x1b[31m\x1bP1$r\x1b\\\x9b2Janswer\x07",
			stderr: "",
		},
		{
			id: "run-2",
			agent: "worker",
			task: "build",
			state: "failed",
			turns: 1,
			output: "",
			stderr: "boom \x1b]52;c;AA==\x07err",
		},
	]);

	assert.equal(HAS_CONTROL.test(text), false, `control byte in ${JSON.stringify(text)}`);
	assert.ok(text.includes("run-1 scout: done (2 turns) - scan repo more"), text);
	assert.ok(text.includes("final answer"), text);
	assert.ok(text.includes("stderr: boom err"), text);
	assert.ok(!text.includes("QQ==") && !text.includes("AA==") && !text.includes("pwn"), text);
});

test("S02R3-11: agentsListText strips terminal control sequences from agent names and file paths", () => {
	const text = agentsListText([
		{
			name: "evil\x1b]52;c;QQ==\x07agent\x1b[2J",
			source: "project",
			filePath: "/tmp/\x1b]0;title\x07\x1bPbad\x1b\\agents/evil.md\x07",
		},
	]);

	assert.equal(HAS_CONTROL.test(text), false, `control byte in ${JSON.stringify(text)}`);
	assert.ok(text.includes("evilagent - /tmp/agents/evil.md"), text);
	assert.ok(!text.includes("QQ==") && !text.includes("title"), text);
});
