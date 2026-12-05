// Wave-3 wiring in AgentSession (OpenCode audit): the subagent max-turns summary (10), instruction notes (23) and the
// edit miss hint (11). Each case runs the flagged path and checks that the default request is unchanged.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall, type Message, type SimpleStreamOptions } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	MAX_TURNS_ENV,
	MAX_TURNS_SUMMARY_ENV,
	TOOLS_DISABLED_REASON,
} from "../../../src/core/subagent/max-turns-summary.ts";
import type { ResourceLoader } from "../../../src/index.ts";
import { createTestResourceLoader } from "../../session-builders/session-builders.ts";
import { createHarness, getMessageText, getToolResult, type Harness } from "../../suite/harness.ts";

const echo: AgentTool = {
	name: "echo",
	label: "echo",
	description: "echo",
	parameters: Type.Object({ v: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "echoed" }], details: {} }),
};

describe("subagent max-turns summary (finding 10)", () => {
	let harness: Harness | undefined;
	let saved: Record<string, string | undefined>;

	beforeEach(() => {
		saved = { limit: process.env[MAX_TURNS_ENV], summary: process.env[MAX_TURNS_SUMMARY_ENV] };
	});

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
		for (const [key, value] of [
			[MAX_TURNS_ENV, saved.limit],
			[MAX_TURNS_SUMMARY_ENV, saved.summary],
		] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	interface Request {
		messages: Message[];
		options: SimpleStreamOptions | undefined;
	}

	const toolTurn = () => fauxAssistantMessage([fauxToolCall("echo", { v: "a" })], { stopReason: "toolUse" });

	/** Two tool turns, then a third request that answers with `third`; returns every request the model saw. */
	async function run(third: ReturnType<typeof toolTurn>, extra: ReturnType<typeof toolTurn>[] = []) {
		harness = await createHarness({ tools: [echo], initialActiveToolNames: ["echo"] });
		const requests: Request[] = [];
		const record =
			(reply: ReturnType<typeof toolTurn>) => (context: { messages: Message[] }, options?: SimpleStreamOptions) => {
				requests.push({ messages: structuredClone(context.messages), options });
				return reply;
			};
		harness.setResponses([toolTurn(), toolTurn(), third, ...extra].map(record));
		await harness.session.prompt("work");
		return requests;
	}

	it("makes turn N+1 a tool-less summary turn", async () => {
		process.env[MAX_TURNS_ENV] = "2";
		process.env[MAX_TURNS_SUMMARY_ENV] = "1";
		const requests = await run(fauxAssistantMessage("summary"));
		expect(requests).toHaveLength(3);
		for (const request of requests.slice(0, 2)) expect(request.options?.toolChoice).toBeUndefined();
		const last = requests[2];
		expect(last.options?.toolChoice).toBe("none");
		expect(getMessageText(last.messages.at(-1))).toContain("tools are now disabled");
		// The instruction rides this request only; the transcript stays clean.
		expect(harness?.session.messages.map((message) => getMessageText(message)).join("\n")).not.toContain(
			"tools are now disabled",
		);
	});

	it("blocks a tool call made on the summary turn", async () => {
		process.env[MAX_TURNS_ENV] = "2";
		process.env[MAX_TURNS_SUMMARY_ENV] = "1";
		await run(toolTurn(), [fauxAssistantMessage("done")]);
		harness?.allowPrefixBreak(
			"the max-turns summary instruction rides one request only and is dropped from the next",
		);
		const result = getToolResult(harness as Harness, "echo");
		expect(result.isError).toBe(true);
		expect(getMessageText(result)).toContain(TOOLS_DISABLED_REASON);
	});

	it("changes nothing without the parent's env", async () => {
		delete process.env[MAX_TURNS_ENV];
		delete process.env[MAX_TURNS_SUMMARY_ENV];
		const requests = await run(fauxAssistantMessage("plain"));
		const last = requests[2];
		expect(last.options?.toolChoice).toBeUndefined();
		expect(getMessageText(last.messages.at(-1))).not.toContain("tools are now disabled");
		expect(getMessageText(getToolResult(harness as Harness, "echo"))).toBe("echoed");
	});

	it("needs both env values and a positive integer limit", async () => {
		process.env[MAX_TURNS_ENV] = "2";
		delete process.env[MAX_TURNS_SUMMARY_ENV];
		expect((await run(fauxAssistantMessage("a")))[2].options?.toolChoice).toBeUndefined();
		harness?.cleanup();
		process.env[MAX_TURNS_SUMMARY_ENV] = "1";
		process.env[MAX_TURNS_ENV] = "0";
		expect((await run(fauxAssistantMessage("b")))[2].options?.toolChoice).toBeUndefined();
	});
});

describe("instruction diff note (finding 23)", () => {
	let harness: Harness | undefined;
	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	const body = Array.from({ length: 60 }, (_, i) => `Rule ${i}: keep functions short and tested.`).join("\n");

	/** Prompts twice with an AGENTS.md edited in between; returns the system message that carried the update. */
	async function update(experimental: Record<string, boolean>) {
		let content = body;
		const resourceLoader: ResourceLoader = {
			...createTestResourceLoader(),
			getAgentsFiles: () => ({ agentsFiles: [{ path: "/repo/AGENTS.md", content }] }),
		};
		harness = await createHarness({ resourceLoader, settings: { experimental } });
		const contexts: Message[][] = [];
		const reply = (context: { messages: Message[] }) => {
			contexts.push(structuredClone(context.messages));
			return fauxAssistantMessage("ok");
		};
		harness.setResponses([reply, reply]);
		await harness.session.prompt("one");
		content = body.replace("Rule 7: keep", "Rule 7: always keep");
		// Re-applying the loadout rebuilds the prompt from the loader (reload() would also drop the faux provider).
		harness.session.setActiveToolsByName(harness.session.getActiveToolNames());
		await harness.session.prompt("two");
		return contexts[1].findLast((message) => message.role === "system");
	}

	it("adds a diff note next to the full section when on", async () => {
		const message = await update({ instructionDiff: true });
		if (message?.role !== "system") throw new Error("no system update");
		expect(message.sections?.project_context).toContain("Rule 7: always keep");
		expect(message.sections?.project_context).toContain("Rule 30");
		expect(message.sectionUpdates?.project_context).toContain("changed. Here's the diff:");
		expect(message.sectionUpdates?.project_context).not.toContain("Rule 30");
	});

	it("sends no note when off", async () => {
		const message = await update({});
		if (message?.role !== "system") throw new Error("no system update");
		expect(message.sections?.project_context).toContain("Rule 7: always keep");
		expect(message.sectionUpdates).toBeUndefined();
	});
});

describe("edit miss hint (finding 11)", () => {
	let harness: Harness | undefined;
	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	/** The edit tool's error text for an oldText whose whitespace differs from the file's. */
	async function missError(experimental: Record<string, boolean>): Promise<string> {
		harness = await createHarness({
			settings: { experimental, tools: { edit: { requireReadBeforeEdit: "off" } } },
		});
		mkdirSync(harness.tempDir, { recursive: true });
		writeFileSync(join(harness.tempDir, "f.js"), "function total(xs) {\n\tlet sum = 0;\n\treturn sum;\n}\n");
		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("edit", {
						path: "f.js",
						edits: [{ oldText: "function total(xs) {\n  let sum = 1;\n  return sum;\n}", newText: "x" }],
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);
		await harness.session.setActiveToolsByName(["edit"]);
		await harness.session.prompt("fix");
		return getMessageText(getToolResult(harness, "edit"));
	}

	it("appends the closest lines to the error when on, and nothing when off", async () => {
		expect(await missError({ editMissHint: true })).toContain("The closest lines in the file:");
		harness?.cleanup();
		const off = await missError({});
		expect(off).toContain("Could not find");
		expect(off).not.toContain("closest lines");
	});
});
