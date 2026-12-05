// Audit finding 15: per-call `isolated` and `outputSchema` for subagents (NYCODE_SUBAGENT_TYPED=1).
import type { Message } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subagentParams } from "../../../../src/extensions/subagent/core/params.ts";
import type { SingleResult } from "../../../../src/extensions/subagent/core/types.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";
import {
	checkTypedOutput,
	checkTypedText,
	withIsolation,
	withOutputContract,
} from "../../../../src/extensions/subagent/typed-output/index.ts";

afterEach(() => vi.unstubAllEnvs());

const schema = {
	type: "object",
	properties: { files: { type: "array", items: { type: "string" } }, ok: { type: "boolean" } },
	required: ["files", "ok"],
};

function result(text: string): SingleResult {
	const messages = [{ role: "assistant", content: [{ type: "text", text }] }] as unknown as Message[];
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 };
	return { agent: "a", agentSource: "user", task: "t", exitCode: 0, messages, stderr: "", usage };
}

describe("checkTypedText", () => {
	it("accepts the last json block and returns the bare JSON", () => {
		const checked = checkTypedText('Done.\n```json\n{"files":["a.ts"],"ok":true}\n```', schema);
		expect(checked).toEqual({ kind: "valid", text: JSON.stringify({ files: ["a.ts"], ok: true }, null, 2) });
	});

	it("accepts an answer that is only JSON", () => {
		expect(checkTypedText('{"files":[],"ok":false}', schema).kind).toBe("valid");
	});

	it("rejects a missing JSON value and a schema mismatch with the reason", () => {
		expect(checkTypedText("no json here", schema)).toEqual({
			kind: "invalid",
			reason: "the final answer has no JSON value",
		});
		const mismatch = checkTypedText('```json\n{"files":"a.ts"}\n```', schema);
		expect(mismatch.kind).toBe("invalid");
		expect(mismatch.kind === "invalid" && mismatch.reason).toContain("Validation failed");
	});
});

describe("checkTypedOutput", () => {
	it("replaces the final answer by the JSON on success", () => {
		const checked = checkTypedOutput(result('```json\n{"files":["x"],"ok":true}\n```'), schema);
		expect(checked.exitCode).toBe(0);
		const firstMsg = checked.messages[0];
		expect(firstMsg?.role).toBe("assistant");
		const firstBlock = firstMsg && firstMsg.role === "assistant" ? firstMsg.content[0] : undefined;
		expect(firstBlock?.type).toBe("text");
		expect(JSON.parse(firstBlock && firstBlock.type === "text" ? firstBlock.text : "")).toEqual({
			files: ["x"],
			ok: true,
		});
	});

	it("fails the run when the answer does not match", () => {
		const checked = checkTypedOutput(result("sorry"), schema);
		expect(checked.exitCode).toBe(1);
		expect(checked.stderr).toContain("outputSchema: the final answer has no JSON value");
	});
});

describe("isolation and contract", () => {
	it("isolates only the named agent", () => {
		const agents: AgentConfig[] = [
			{ name: "a", description: "", systemPrompt: "", source: "user", filePath: "/a.md" },
			{ name: "b", description: "", systemPrompt: "", source: "user", filePath: "/b.md" },
		];
		expect(withIsolation(agents, "a").map((agent) => agent.isolation)).toEqual(["worktree", undefined]);
	});

	it("appends the schema to the task", () => {
		expect(withOutputContract("do it", schema)).toContain(JSON.stringify(schema));
	});
});

describe("tool schema", () => {
	it("offers isolated/outputSchema only under NYCODE_SUBAGENT_TYPED=1, in single and tasks[]", () => {
		expect(subagentParams().properties).not.toHaveProperty("isolated");
		vi.stubEnv("NYCODE_SUBAGENT_TYPED", "1");
		for (const routing of [false, true]) {
			const params = subagentParams(routing);
			expect(params.properties).toHaveProperty("isolated");
			expect(params.properties).toHaveProperty("outputSchema");
			expect(params.properties.tasks.items.properties).toHaveProperty("outputSchema");
			expect(params.properties.tasks.items.properties).toHaveProperty("agent");
		}
		expect(subagentParams(true).properties.tasks.items.properties).toHaveProperty("model");
	});
});
