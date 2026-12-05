// Regression test for S02G3R1-002: exact Claude MCP tool names (including dashed, dotted,
// slashed, overlong hashed, and collision-suffixed names) must translate to Nycode's sanitized
// registered name rather than being treated as server prefixes.
import { afterEach, describe, expect, it } from "vitest";
import { agentInvocationArgs, setKnownMcpAliases } from "../../../../src/extensions/subagent/core/child.ts";
import { type AgentConfig, expandMcpToolPatterns } from "../../../../src/extensions/subagent/registry/agents.ts";

describe("expandMcpToolPatterns exact Claude MCP tool names (S02G3R1-002)", () => {
	afterEach(() => {
		setKnownMcpAliases([]);
	});

	it("translates exact dashed, dotted, slashed, overlong hashed, and collision-suffixed names", () => {
		const longClaude = "mcp__my-server__very_long_tool_name_that_exceeds_sixty_four_characters_total";
		const longNycode = "mcp__my_server__very_long_tool_name_that_exceeds_sixty__a1b2c3d4";
		const aliases = [
			{ claude: "mcp__my-server__delete-item", nycode: "mcp__my_server__delete_item" },
			{ claude: "mcp__my-server__delete_item", nycode: "mcp__my_server__delete_item_deadbeef" },
			{ claude: "mcp__my-server__list-items", nycode: "mcp__my_server__list_items" },
			{ claude: "mcp__api.v1__users/create", nycode: "mcp__api_v1__users_create" },
			{ claude: longClaude, nycode: longNycode },
		];

		expect(expandMcpToolPatterns(["mcp__my-server__delete-item"], aliases)).toEqual(["mcp__my_server__delete_item"]);
		expect(expandMcpToolPatterns(["mcp__my-server__delete_item"], aliases)).toEqual([
			"mcp__my_server__delete_item_deadbeef",
		]);
		expect(expandMcpToolPatterns(["mcp__api.v1__users/create"], aliases)).toEqual(["mcp__api_v1__users_create"]);
		expect(expandMcpToolPatterns([longClaude], aliases)).toEqual([longNycode]);
	});

	it("preserves server-wide, server-glob, and all-server patterns without treating exact tools as prefixes", () => {
		const aliases = [
			{ claude: "mcp__my-server__foo", nycode: "mcp__my_server__foo" },
			{ claude: "mcp__my-server__foo__bar", nycode: "mcp__my_server__foo__bar" },
			{ claude: "mcp__other__read", nycode: "mcp__other__read" },
		];

		expect(expandMcpToolPatterns(["mcp__my-server__foo"], aliases)).toEqual(["mcp__my_server__foo"]);
		expect(expandMcpToolPatterns(["mcp__my-server"], aliases)).toEqual([
			"mcp__my_server__foo",
			"mcp__my_server__foo__bar",
		]);
		expect(expandMcpToolPatterns(["mcp__my-server__*"], aliases)).toEqual([
			"mcp__my_server__foo",
			"mcp__my_server__foo__bar",
		]);
		expect(expandMcpToolPatterns(["mcp__*"], aliases)).toEqual([
			"mcp__my_server__foo",
			"mcp__my_server__foo__bar",
			"mcp__other__read",
		]);
	});

	it("passes exact disallowed Claude MCP tool names in sanitized form to child --exclude-tools", () => {
		setKnownMcpAliases([
			{ claude: "mcp__my-server__delete-item", nycode: "mcp__my_server__delete_item" },
			{ claude: "mcp__my-server__list-items", nycode: "mcp__my_server__list_items" },
		]);

		const agent: AgentConfig = {
			name: "guarded",
			description: "Agent denying one dashed MCP tool",
			disallowedTools: ["mcp__my-server__delete-item"],
			systemPrompt: "Be safe.",
			source: "user",
			filePath: "guarded.md",
		};

		const args = agentInvocationArgs(agent);
		const idx = args.indexOf("--exclude-tools");
		expect(idx).toBeGreaterThanOrEqual(0);
		expect(args[idx + 1]).toBe("mcp__my_server__delete_item");
	});
});
