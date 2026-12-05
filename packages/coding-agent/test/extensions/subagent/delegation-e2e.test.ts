// End-to-end check of the eval-gated subagent delegation (Achados 10 and 31) with a real child Nycode process.
// The faux provider exists only inside this test process, so the child talks to a loopback server that speaks
// the OpenAI chat completions stream; no real provider, key or network is involved.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { runSingleAgent } from "../../../src/extensions/subagent/core/run.ts";
import type { SingleResult, SubagentDetails } from "../../../src/extensions/subagent/core/types.ts";
import { completedTurnPrefix, type Delegation } from "../../../src/extensions/subagent/delegation.ts";
import type { AgentConfig } from "../../../src/extensions/subagent/registry/agents.ts";
import { assistantMsg, userMsg } from "../../session-builders/session-builders.ts";

interface ChatRequest {
	messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>;
	tools?: Array<{ function: { name: string } }>;
}

/** One scripted reply of the mock model: a tool call with raw JSON arguments, or a final text. */
type Reply = { kind: "toolCall"; toolCall: string; args: string } | { kind: "text"; text: string };

function sse(chunk: unknown): string {
	return `data: ${JSON.stringify(chunk)}\n\n`;
}

function streamReply(reply: Reply, turn: number): string {
	const base = { id: `chatcmpl-${turn}`, object: "chat.completion.chunk", created: 0, model: "m" };
	const delta =
		reply.kind === "text"
			? { role: "assistant", content: reply.text }
			: {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: `call_${turn}`,
							type: "function",
							function: { name: reply.toolCall, arguments: reply.args },
						},
					],
				};
	return [
		sse({ ...base, choices: [{ index: 0, delta, finish_reason: null }] }),
		sse({
			...base,
			choices: [{ index: 0, delta: {}, finish_reason: reply.kind === "text" ? "stop" : "tool_calls" }],
		}),
		sse({ ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
		"data: [DONE]\n\n",
	].join("");
}

async function readBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf8");
}

/** A loopback chat completions endpoint that answers each request with the next scripted reply. */
async function startMockModel(replies: Reply[]): Promise<{ server: Server; url: string; requests: ChatRequest[] }> {
	const requests: ChatRequest[] = [];
	const server = createServer(async (req, res) => {
		const body = JSON.parse(await readBody(req)) as ChatRequest;
		requests.push(body);
		const reply = replies[Math.min(requests.length - 1, replies.length - 1)];
		if (!reply) throw new Error("mock model requires at least one scripted reply");
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(streamReply(reply, requests.length));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { server, url: `http://127.0.0.1:${port}/v1`, requests };
}

const dirs: string[] = [];
let savedArgv1: string | undefined;
let savedAgentDir: string | undefined;
let mock: Awaited<ReturnType<typeof startMockModel>> | undefined;

beforeEach(() => {
	savedArgv1 = process.argv[1];
	savedAgentDir = process.env[ENV_AGENT_DIR];
});

afterEach(async () => {
	if (savedArgv1 !== undefined) process.argv[1] = savedArgv1;
	if (savedAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
	else process.env[ENV_AGENT_DIR] = savedAgentDir;
	const currentMock = mock;
	if (currentMock) await new Promise<void>((resolve) => currentMock.server.close(() => resolve()));
	mock = undefined;
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

/** Point child spawns at the CLI source and at an agent dir whose models.json names the mock endpoint. */
function useMockChild(url: string): string {
	const agentDir = temp("nycode-deleg-agent-");
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: { mock: { baseUrl: url, api: "openai-completions", apiKey: "mock-key", models: [{ id: "m" }] } },
		}),
	);
	process.env[ENV_AGENT_DIR] = agentDir;
	// getNycodeInvocation re-runs process.argv[1]; under vitest that is the test runner, not Nycode.
	process.argv[1] = join(import.meta.dirname, "../../../src/cli.ts");
	return agentDir;
}

const worker: AgentConfig = {
	name: "worker",
	description: "delegation test agent",
	// An allowlist without structured_output: the run must add it, or the child never sees the tool.
	tools: ["read"],
	// Without a model the child has none it can run, and the parent's respawn loop takes over.
	model: "mock/m",
	systemPrompt: "",
	source: "user",
	filePath: "",
};

function run(cwd: string, delegation: Delegation): Promise<SingleResult> {
	return runSingleAgent({
		defaultCwd: cwd,
		agents: [worker],
		agentName: "worker",
		task: "Report the secret number.",
		makeDetails: (results): SubagentDetails => ({
			mode: "single",
			agentScope: "user",
			projectAgentsDir: null,
			results,
		}),
		delegation,
	});
}

const textOf = (content: unknown): string => (typeof content === "string" ? content : JSON.stringify(content ?? ""));

describe("subagent delegation with a real child process", () => {
	it("forkContext hands the parent's completed turns to the child; outputSchema returns validated JSON", async () => {
		mock = await startMockModel([
			{ kind: "toolCall", toolCall: "structured_output", args: '{"answer":"forty-two"}' },
			{ kind: "toolCall", toolCall: "structured_output", args: '{"answer":42}' },
			{ kind: "text", text: "done" },
		]);
		useMockChild(mock.url);
		const cwd = temp("nycode-deleg-cwd-");

		const parent = SessionManager.inMemory(cwd);
		parent.appendMessage(userMsg("The secret number is 42."));
		parent.appendMessage(assistantMsg("Noted."));
		parent.appendMessage(userMsg("Delegate the report."));
		const result = await run(cwd, {
			fork: { entries: completedTurnPrefix(parent.getBranch()), model: "mock/m" },
			outputSchema: { type: "object", properties: { answer: { type: "number" } }, required: ["answer"] },
		});

		expect(result.errorMessage).toBeUndefined();
		expect(result.exitCode).toBe(0);
		expect(mock.requests.length).toBeGreaterThanOrEqual(3);

		// The child's first request starts with the forked turns (the trailing user message is dropped) and the task.
		const first = mock.requests[0];
		expect(first).toBeDefined();
		if (!first) return;
		const firstText = first.messages.map((m) => textOf(m.content)).join("\n");
		expect(firstText).toContain("The secret number is 42.");
		expect(firstText).toContain("Noted.");
		expect(firstText).not.toContain("Delegate the report.");
		expect(firstText).toContain("Report the secret number.");
		expect(first.tools?.map((t) => t.function.name)).toEqual(expect.arrayContaining(["read", "structured_output"]));

		// The schema-invalid call is rejected in-turn and the child retries.
		const retry = mock.requests[1]?.messages.find((m) => m.role === "tool");
		expect(textOf(retry?.content)).toMatch(/answer/);

		const finalText = result.messages
			.flatMap((m) => (m.role === "assistant" ? m.content : []))
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("\n");
		expect(finalText).toContain("Structured output (validated):");
		expect(finalText).toContain('"answer": 42');
	}, 60_000);

	it("fails the run when the child ends without calling structured_output", async () => {
		mock = await startMockModel([{ kind: "text", text: "I will not call the tool." }]);
		useMockChild(mock.url);
		const cwd = temp("nycode-deleg-none-");

		const result = await run(cwd, { outputSchema: { type: "object" } });

		expect(result.exitCode).toBe(1);
		expect(result.errorMessage).toContain("without calling structured_output");
		expect(mock.requests).toHaveLength(1);
	}, 60_000);
});
