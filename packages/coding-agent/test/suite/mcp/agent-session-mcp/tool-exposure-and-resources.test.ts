// AgentSession MCP integration: tool filters, codemode-only and direct tools, resources, exposure overrides, server descriptions.

import { readFileSync, rmSync } from "node:fs";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import type { ToolResultMessage } from "@nycode/ai/compat";
import { createMcpToolName } from "@nycode/mcp";
import { describe, expect, it } from "vitest";
import { setBypassState } from "../../../../src/core/permissions/bypass-state.ts";
import { TOOL_SEARCH_DESCRIPTION } from "../../../../src/extensions/tool-search/tool.ts";
import { getMessageText, getToolResult as toolResult } from "../../harness.ts";
import { SERVER_TOOLS, TINY_PNG_BASE64, waitFor } from "./agent-session-mcp-test-support.ts";
import { declaredToolNames, nestedToolNames, serversSection, setup } from "./integration-test-support.ts";

describe("AgentSession MCP integration", () => {
	it("keeps MCP tools when --tools names no MCP tool", async () => {
		for (const exposure of ["codemode", "deferred"] as const) {
			const { harness } = await setup(exposure, undefined, {
				allowedToolNames: ["read", "codemode"],
				resources: true,
			});
			expect(harness.session.getActiveToolNames()).toEqual(["read", "codemode"]);
			expect(nestedToolNames(harness)).toEqual(
				expect.arrayContaining(["mcp__docs__search", "mcp__docs__fail", "list_mcp_resources", "read_mcp_resource"]),
			);
			expect(harness.session.getAllTools().map((tool) => tool.name)).not.toContain("bash");
		}

		// A direct MCP tool stays registered but is declared only when --tools names it.
		const { harness } = await setup("codemode", undefined, {
			allowedToolNames: ["codemode"],
			toolExposure: { fail: "direct" },
		});
		await waitFor(() => expect(harness.session.getAllTools().map((tool) => tool.name)).toContain("mcp__docs__fail"));
		expect(harness.session.getActiveToolNames()).toEqual(["codemode"]);
	});

	it("removes MCP tools with --no-tools", async () => {
		// The first prompt waits for servers with direct tools, so their tools would be registered by then.
		const { harness, servers } = await setup("direct", undefined, { allowedToolNames: [], waitForTools: false });
		harness.setResponses([fauxAssistantMessage("done")]);
		await harness.session.prompt("go");

		expect(servers).toHaveLength(1);
		expect(harness.session.getAllTools()).toEqual([]);
		expect(harness.session.getActiveToolNames()).toEqual([]);
	});

	it("does not declare unnamed MCP tools restored from the transcript", async () => {
		const first = await setup("direct");
		first.harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await first.harness.session.prompt("first");
		await first.harness.session.prompt("second");
		expect(declaredToolNames(first.harness)).toContain("mcp__docs__search");

		// Like `nycode --tools read,codemode -c` followed by /tree.
		const second = await setup("direct", undefined, {
			allowedToolNames: ["read", "codemode"],
			sessionManager: first.harness.sessionManager,
		});
		const firstAssistant = second.harness.sessionManager
			.getBranch()
			.find((entry) => entry.type === "message" && entry.message.role === "assistant");
		if (!firstAssistant) throw new Error("No assistant entry");
		await second.harness.session.navigateTree(firstAssistant.id);

		// The transcript's loadout is restored without the MCP tools it declared.
		expect(second.harness.session.getActiveToolNames()).toEqual([]);
		expect(second.harness.session.getAllTools().map((tool) => tool.name)).toContain("mcp__docs__search");
	});

	it("lets tool_search declare unnamed MCP tools when --tools names it", async () => {
		const { harness } = await setup("deferred", undefined, { allowedToolNames: ["tool_search"] });
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "search the docs", limit: 1 })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("loaded"),
		]);
		await harness.session.prompt("load");

		expect(harness.session.getActiveToolNames()).toEqual(["tool_search", "mcp__docs__search"]);
	});

	it("filters MCP tools by the mcp__ entries of --tools", async () => {
		const { harness } = await setup("codemode", undefined, {
			allowedToolNames: ["codemode", "mcp__docs__s*"],
			resources: true,
			toolExposure: { shot: "direct" },
		});
		await waitFor(() => expect(harness.session.getActiveToolNames()).toEqual(["codemode", "mcp__docs__shot"]));
		const registered = harness.session.getAllTools().map((tool) => tool.name);
		expect(registered).toEqual(expect.arrayContaining(["mcp__docs__search", "mcp__docs__shot"]));
		expect(registered).not.toContain("mcp__docs__fail");
		expect(registered).not.toContain("list_mcp_resources");
	});

	it("removes MCP tools matching --exclude-tools patterns", async () => {
		const { harness } = await setup("codemode", undefined, {
			allowedToolNames: ["codemode"],
			excludedToolNames: ["mcp__docs__f*"],
		});
		const registered = harness.session.getAllTools().map((tool) => tool.name);
		expect(registered).toContain("mcp__docs__search");
		expect(registered).not.toContain("mcp__docs__fail");
	});

	it("exposes codemode-only MCP tools through codemode and hides them from the model", async () => {
		const { harness, calls } = await setup("codemode");
		const searchName = createMcpToolName("docs", "search");
		// MCP tools resolve to their CallToolResult, errors included.
		// Bypass mode enables calling the destructiveHint: true fixture tool without interactive UI.
		setBypassState(true);
		try {
			harness.setResponses([
				fauxAssistantMessage(
					[
						fauxToolCall("codemode", {
							code: `
								const [a, b] = await Promise.allSettled([
									tools.${searchName}({ query: "mcp" }),
									tools.${searchName}({ query: "nycode" }),
								]);
								const failure = await tools.mcp__docs__fail({});
								const shot = await tools.mcp__docs__shot({});
								image(shot.content[0]);
								text(JSON.stringify({
									hits: [...a.value.structuredContent.hits, ...b.value.structuredContent.hits],
									failed: failure.isError,
									failure: failure.content[0].text,
									found: ALL_TOOLS.filter((tool) => tool.name.includes("search")).map((tool) => tool.name),
								}));
							`,
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("search the docs");

			// Exec was activated for the codemode-exposed server; MCP tools are never declared.
			expect(harness.session.getActiveToolNames()).toEqual(["codemode"]);
			expect(declaredToolNames(harness)).toEqual(["codemode"]);
			expect(nestedToolNames(harness)).toEqual(["mcp__docs__fail", searchName, "mcp__docs__shot"]);
			// The description lists neither the server nor its tools; scripts search for them.
			const codemode = harness.session.agent.state.tools.find((tool) => tool.name === "codemode");
			expect(codemode?.description).not.toContain("mcp__docs");
			expect(codemode?.description).not.toContain("Shared MCP Types:");

			const result = toolResult(harness, "codemode");
			expect(result.isError).toBe(false);
			// Output items keep the order the script produced them in; each image follows the path it was saved to.
			const savedPath = /^\[Image saved to (\S+\.png) \(image\/png, \d+B\)\]$/.exec(
				(result.content[1] as { text: string }).text,
			)?.[1];
			expect(savedPath).toBeDefined();
			try {
				expect(readFileSync(savedPath!).toString("base64")).toBe(TINY_PNG_BASE64);
			} finally {
				if (savedPath) rmSync(savedPath, { force: true });
			}
			expect(result.content[2]).toEqual({ type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" });
			expect(JSON.parse((result.content[3] as { text: string }).text)).toEqual({
				hits: ["mcp guide", "mcp faq", "nycode guide", "nycode faq"],
				failed: true,
				failure: "server exploded",
				found: [searchName],
			});
			expect(result.content).toHaveLength(4);
			expect(calls).toEqual(['search:{"query":"mcp"}', 'search:{"query":"nycode"}', "fail:{}", "shot:{}"]);
		} finally {
			setBypassState(false);
		}
	});

	it("WP-16 (#96): blocks destructiveHint: true MCP calls in safe mode without UI (direct and via codemode)", async () => {
		setBypassState(false);
		const { harness: directHarness, calls: directCalls } = await setup("direct");
		directHarness.setResponses([
			fauxAssistantMessage([fauxToolCall("mcp__docs__fail", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("blocked"),
		]);
		await directHarness.session.prompt("try fail");
		const directRes = toolResult(directHarness, "mcp__docs__fail");
		expect(directRes.isError).toBe(true);
		expect(getMessageText(directRes)).toContain("destructiveHint: true");
		expect(directCalls).toEqual([]);

		const { harness: codeHarness, calls: codeCalls } = await setup("codemode");
		codeHarness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: `
							let blockedMsg = "";
							try {
								await tools.mcp__docs__fail({});
							} catch (err) {
								blockedMsg = String(err);
							}
							const ok = await tools.mcp__docs__search({ query: "safe" });
							text(JSON.stringify({ blockedMsg, hits: ok.structuredContent.hits }));
						`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);
		await codeHarness.session.prompt("try nested fail");
		const codeRes = toolResult(codeHarness, "codemode");
		const parsed = JSON.parse(getMessageText(codeRes).split("\n").at(-1) ?? "") as {
			blockedMsg: string;
			hits: string[];
		};
		expect(parsed.blockedMsg).toContain("destructiveHint: true");
		expect(parsed.hits).toEqual(["safe guide", "safe faq"]);
		expect(codeCalls).toEqual(['search:{"query":"safe"}']);
	});

	it("keeps codemode-only MCP tools callable across tree navigation", async () => {
		const { harness } = await setup("codemode");
		const searchName = createMcpToolName("docs", "search");
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("first");
		await harness.session.prompt("second");
		expect(harness.session.getActiveToolNames()).toEqual(["codemode"]);
		expect(nestedToolNames(harness)).toContain(searchName);

		const firstAssistant = harness.sessionManager
			.getBranch()
			.find((entry) => entry.type === "message" && entry.message.role === "assistant");
		if (!firstAssistant) throw new Error("No assistant entry");
		await harness.session.navigateTree(firstAssistant.id);

		expect(harness.session.getActiveToolNames()).toEqual(["codemode"]);
		expect(nestedToolNames(harness)).toContain(searchName);
	});

	// Regression: #10239.
	it.each([false, true])("routes tools whose names differ only in - and _ (reverse: %s)", async (reverse) => {
		const tools = [
			{ name: "read-file", description: "dashed", inputSchema: { type: "object", properties: {} } },
			{ name: "read_file", description: "underscored", inputSchema: { type: "object", properties: {} } },
		];
		if (reverse) tools.reverse();
		const { harness, calls } = await setup("codemode", () => [...tools, ...SERVER_TOOLS]);
		const code = `for (const query of ["dashed", "underscored"]) await tools[(await searchTools(query))[0].name]({});`;
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("go");

		expect(calls).toEqual(["read-file:{}", "read_file:{}"]);
	});

	it("rejects direct model calls to codemode-only MCP tools", async () => {
		const { harness, calls } = await setup("codemode");
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall(createMcpToolName("docs", "search"), { query: "x" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("go");

		const result = toolResult(harness, "mcp__docs__search");
		expect(result.isError).toBe(true);
		expect(getMessageText(result)).toBe("Tool mcp__docs__search not found");
		expect(calls).toEqual([]);
	});

	it("declares directly exposed MCP tools to the model", async () => {
		const { harness } = await setup("direct");
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("mcp__docs__search", { query: "direct" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("go");

		// MCP tools are declared in name order, not the server's listing order (achado 05: a stable cache prefix).
		expect(declaredToolNames(harness)).toEqual(["mcp__docs__fail", "mcp__docs__search", "mcp__docs__shot"]);
		expect(harness.session.getActiveToolNames()).not.toContain("codemode");
		// Boolean annotation hints are passed on for permission extensions.
		const annotations = new Map(harness.session.getAllTools().map((tool) => [tool.name, tool.annotations]));
		expect(annotations.get("mcp__docs__fail")).toEqual({ destructiveHint: true, readOnlyHint: false });
		expect(annotations.get("mcp__docs__search")).toBeUndefined();
		const result = toolResult(harness, "mcp__docs__search");
		expect(getMessageText(result)).toBe("direct guide\ndirect faq");
	});

	it.each([
		"direct",
		"codemode",
	] as const)("withdraws and restores %s MCP tools the server changes", async (exposure) => {
		let tools = SERVER_TOOLS;
		const { harness, servers } = await setup(exposure, () => tools);
		harness.setResponses([fauxAssistantMessage("ready")]);
		await harness.session.prompt("start");
		// Direct tools are declared to the model, codemode tools are only callable from codemode.
		const reachable = () => (exposure === "direct" ? harness.session.getActiveToolNames() : nestedToolNames(harness));
		const listChanged = async () => {
			await servers[0].send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			await new Promise((resolve) => setTimeout(resolve, 10));
		};
		expect(reachable()).toContain("mcp__docs__fail");

		tools = SERVER_TOOLS.filter((tool) => tool.name !== "fail");
		await listChanged();
		expect(reachable()).not.toContain("mcp__docs__fail");
		expect(reachable()).toContain("mcp__docs__search");
		const codemode = harness.session.agent.state.tools.find((tool) => tool.name === "codemode");
		expect(codemode?.description ?? "").not.toContain("mcp__docs__fail");

		tools = SERVER_TOOLS;
		await listChanged();
		expect(reachable()).toContain("mcp__docs__fail");
	});

	it("lists and reads resources with Codex's resource tools", async () => {
		const { harness, calls } = await setup("direct", undefined, { resources: true });
		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("list_mcp_resources", {}),
					fauxToolCall("list_mcp_resource_templates", { server: "docs" }),
					fauxToolCall("read_mcp_resource", { server: "docs", uri: "docs://pages/setup" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxToolCall("read_mcp_resource", { server: "nope", uri: "docs://x" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("read");

		// The resource tools take the exposure of the servers they reach.
		expect(harness.session.getActiveToolNames()).toEqual(
			expect.arrayContaining(["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]),
		);
		expect(JSON.parse(getMessageText(toolResult(harness, "list_mcp_resources")))).toEqual({
			resources: [{ server: "docs", uri: "docs://intro", name: "intro", mimeType: "text/markdown" }],
		});
		expect(JSON.parse(getMessageText(toolResult(harness, "list_mcp_resource_templates")))).toEqual({
			server: "docs",
			resourceTemplates: [{ server: "docs", uriTemplate: "docs://pages/{slug}", name: "page" }],
		});
		const results = harness.session.messages.filter(
			(message): message is ToolResultMessage =>
				message.role === "toolResult" && message.toolName === "read_mcp_resource",
		);
		expect(getMessageText(results[0])).toBe("# docs://pages/setup");
		expect(results[1].isError).toBe(true);
		expect(getMessageText(results[1])).toBe('MCP server "nope" has no resources. Servers with resources: docs');
		expect(calls).toEqual(["read:docs://pages/setup"]);
		const annotations = harness.session.getAllTools().find((tool) => tool.name === "read_mcp_resource");
		expect(annotations?.annotations).toEqual({ readOnlyHint: true });
	});

	it("makes the resource tools callable from codemode for codemode servers", async () => {
		const { harness, calls } = await setup("codemode", undefined, { resources: true });
		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: `const listed = await tools.list_mcp_resources({ server: "docs" });
const read = await tools.read_mcp_resource({ server: "docs", uri: listed.resources[0].uri });
return { uris: listed.resources.map((r) => r.uri), text: read.contents[0].text };`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("read");

		expect(harness.session.getActiveToolNames()).toEqual(["codemode"]);
		expect(JSON.parse(getMessageText(toolResult(harness, "codemode")).split("\n").at(-1) ?? "")).toEqual({
			uris: ["docs://intro"],
			text: "# docs://intro",
		});
		expect(calls).toEqual(["read:docs://intro"]);
	});

	it("applies per-tool exposure overrides", async () => {
		const { harness } = await setup("hidden", undefined, { toolExposure: { search: "direct", "s*": "codemode" } });
		harness.setResponses([fauxAssistantMessage("ready")]);
		await harness.session.prompt("start");

		// `search` is declared, `shot` is only callable from codemode, `fail` keeps the server's `hidden`.
		expect(declaredToolNames(harness)).toEqual(["codemode", "mcp__docs__search"]);
		expect(nestedToolNames(harness)).toEqual(["mcp__docs__search", "mcp__docs__shot"]);
		const codemode = harness.session.agent.state.tools.find((tool) => tool.name === "codemode");
		expect(codemode?.description).not.toContain("mcp__docs__shot");
		expect(codemode?.description).not.toContain("mcp__docs__fail");
	});

	it("describes the server with its configured description and returns its instructions to scripts", async () => {
		const { harness } = await setup("codemode", undefined, {
			description: "Search the product docs",
			instructions: "Always search before reading.",
			builtInTools: ["tool_search"],
		});
		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: `const docs = await describeNamespace("mcp__docs");
const aliases = await Promise.all(["docs", "mcp__docs"].map((name) => describeNamespace(name)));
return { docs, sameForAliases: aliases.every((alias) => JSON.stringify(alias) === JSON.stringify(docs)), none: await describeNamespace("mcp__nope") };`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("go");

		// The instructions stay out of every tool description.
		const description = (name: string) =>
			harness.session.agent.state.tools.find((tool) => tool.name === name)?.description ?? "";
		expect(description("codemode")).not.toContain("mcp__docs");
		expect(description("tool_search")).toBe(TOOL_SEARCH_DESCRIPTION);
		for (const name of ["codemode", "tool_search"]) expect(description(name)).not.toContain("Always search");
		expect(JSON.parse(getMessageText(toolResult(harness, "codemode")).split("\n").at(-1) ?? "")).toEqual({
			docs: {
				name: "mcp__docs",
				description: "Search the product docs",
				instructions: "Always search before reading.",
				tools: ["mcp__docs__fail", "mcp__docs__search", "mcp__docs__shot"],
			},
			sameForAliases: true,
		});
		// The system prompt lists the server with its configured description rather than its instructions.
		expect(serversSection(harness)).toContain("- mcp__docs (codemode): Search the product docs");
	});
});
