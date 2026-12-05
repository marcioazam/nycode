import { afterEach, describe, expect, it } from "vitest";
import { decidePlanGate, isMutatingBashCommand } from "../../../src/extensions/plan-gate/index.ts";

type Entry = Record<string, unknown>;
let seq = 0;
const nextId = () => `e${++seq}`;

const approve = (): Entry => ({
	type: "custom_message",
	id: nextId(),
	customType: "plan-mode-execute",
	content: "Execute the plan.",
});

const say = (text: string): Entry => ({
	type: "message",
	id: nextId(),
	message: { role: "assistant", content: [{ type: "text", text }] },
});

const call = (name: string, args: Record<string, unknown>, callId = `c${seq + 1}`): Entry => ({
	type: "message",
	id: nextId(),
	message: { role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }] },
});

const toolResult = (callId: string, toolName: string, text: string): Entry => ({
	type: "message",
	id: nextId(),
	message: { role: "toolResult", toolCallId: callId, toolName, content: [{ type: "text", text }] },
});

const completeReview = (callId: string): Entry[] => [
	call("subagent", { agent: "plan-reviewer", task: "review" }, callId),
	toolResult(callId, "subagent", "PLAN_REVIEW: complete"),
];

const savedEnv = process.env.NYCODE_PLAN_GATE_BASH_CHECK;

afterEach(() => {
	if (savedEnv === undefined) delete process.env.NYCODE_PLAN_GATE_BASH_CHECK;
	else process.env.NYCODE_PLAN_GATE_BASH_CHECK = savedEnv;
});

describe("Finding 31: plan-gate bash mutation invalidation", () => {
	it("invalidates PLAN_REVIEW: complete after mutating bash commands", () => {
		for (const cmd of [
			"echo x > a.ts",
			'python3 -c \'open("a.ts", "w").write("x")\'',
			["sed", "-i", "'s/a/b/' src/app.ts"].join(" "),
			"mv old.ts new.ts",
			"npx biome check --write .",
		]) {
			expect(isMutatingBashCommand(cmd)).toBe(true);
			const decision = decidePlanGate([
				approve(),
				...completeReview("r1"),
				call("bash", { command: cmd }),
				say("done"),
			]);
			expect(decision.action).toBe("block");
			expect(decision.why).toBe("edit_after_review");
			expect(decision.message).not.toContain("/docs");
		}
	});

	it("does NOT invalidate PLAN_REVIEW: complete after read-only or pure verification bash commands", () => {
		for (const cmd of [
			"pytest",
			"pytest -q tests/test_app.py",
			"git status",
			"git diff --stat",
			"npm test",
			"vitest --run test/foo.test.ts",
			"git status && pytest -q",
		]) {
			expect(isMutatingBashCommand(cmd)).toBe(false);
			const decision = decidePlanGate([
				approve(),
				...completeReview("r1"),
				call("bash", { command: cmd }),
				say("done"),
			]);
			expect(decision.action).toBe("allow");
			expect(decision.why).toBe("review_complete");
		}
	});

	it("respects NYCODE_PLAN_GATE_BASH_CHECK=0 escape hatch", () => {
		process.env.NYCODE_PLAN_GATE_BASH_CHECK = "0";
		const decision = decidePlanGate([
			approve(),
			...completeReview("r1"),
			call("bash", { command: "echo x > a.ts" }),
			say("done"),
		]);
		expect(decision.action).toBe("allow");
		expect(decision.why).toBe("review_complete");
	});
});
