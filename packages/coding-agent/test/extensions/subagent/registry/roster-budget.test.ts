// Context-economy audit A9: the agent roster of the system prompt has a budget, like the skill listing.
import assert from "node:assert/strict";
import { test } from "vitest";
import { formatAgentRoster } from "../../../../src/extensions/subagent/registry/registry-text.ts";

const agents = (count: number, descriptionChars: number) =>
	Array.from({ length: count }, (_, i) => ({
		name: `agent-${i}`,
		source: "user",
		description: `d${i} ${"x".repeat(descriptionChars)}`,
	}));

test("a roster within budget keeps every description, capped at 200 characters and on one line", () => {
	const roster = formatAgentRoster([{ name: "a", source: "user", description: `first\n  second ${"y".repeat(300)}` }]);
	assert.equal(roster, `- a (user): first second ${"y".repeat(187)}`);
});

test("over budget every description shrinks by the same amount and no agent is dropped", () => {
	const roster = formatAgentRoster(agents(60, 300));
	const lines = roster.split("\n");
	assert.equal(lines.length, 60);
	assert.ok(roster.length <= 8000, String(roster.length));
	// 60 agents at 200 characters pass 8,000; at 80 characters they fit.
	assert.ok(lines.every((line, i) => line.startsWith(`- agent-${i} (user): d${i} x`)));
	assert.equal(new Set(lines.map((line) => line.split(": ")[1].length)).size <= 2, true);
});

test("a roster that cannot fit even without descriptions lists names only", () => {
	const lines = formatAgentRoster(agents(700, 50)).split("\n");
	assert.equal(lines.length, 700);
	assert.equal(lines[0], "- agent-0 (user)");
});

test("the budget follows the model window: 1% of it at four characters per token", () => {
	const many = agents(60, 300);
	assert.ok(formatAgentRoster(many, 200_000).length <= 8000);
	// 1M tokens gives 40,000 characters: every description keeps its 200 characters.
	assert.ok(
		formatAgentRoster(many, 1_000_000)
			.split("\n")
			.every((line) => line.split(": ")[1].length === 200),
	);
});
