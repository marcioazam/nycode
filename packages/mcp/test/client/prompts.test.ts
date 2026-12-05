import { describe, expect, it } from "vitest";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION, McpClient } from "../../src/index.ts";
import { createInMemoryTransportPair } from "../../src/testing/index.ts";

describe("MCP Prompts protocol", () => {
	it("lists prompts across pages, gets prompt with args, and receives list_changed notifications", async () => {
		const pair = createInMemoryTransportPair();
		const handlers = new Map<string, (req: JsonRpcRequest) => unknown>();
		pair.server.onMessage((msg) => {
			if (!("id" in msg) || !("method" in msg)) return;
			const req = msg as JsonRpcRequest;
			const h = handlers.get(req.method);
			queueMicrotask(async () => {
				if (!h) return;
				await pair.server.send({ jsonrpc: "2.0", id: req.id, result: await h(req) });
			});
		});
		await pair.server.start();

		handlers.set("initialize", () => ({
			protocolVersion: LATEST_PROTOCOL_VERSION,
			capabilities: { prompts: { listChanged: true } },
			serverInfo: { name: "prompt-srv", version: "1.0.0" },
		}));
		handlers.set("prompts/list", (req) => {
			const cursor = (req.params as Record<string, unknown> | undefined)?.cursor;
			if (!cursor) {
				return {
					prompts: [{ name: "review", description: "Code review", arguments: [{ name: "pr", required: true }] }],
					nextCursor: "p2",
				};
			}
			return {
				prompts: [{ name: "summarize", description: "Summarize changes" }],
			};
		});
		handlers.set("prompts/get", (req) => {
			const params = req.params as { name: string; arguments?: Record<string, string> };
			return {
				description: `Prompt ${params.name}`,
				messages: [{ role: "user", content: { type: "text", text: `Review PR #${params.arguments?.pr ?? "?"}` } }],
			};
		});

		const client = new McpClient({ name: "nycode", version: "1.0.0" });
		await client.connect(pair.client);

		let changed = 0;
		client.onNotification("notifications/prompts/list_changed", () => {
			changed += 1;
		});

		const prompts = await client.listPrompts();
		expect(prompts.map((p) => p.name)).toEqual(["review", "summarize"]);

		const fetched = await client.getPrompt("review", { pr: "42" });
		expect(fetched.messages).toHaveLength(1);
		expect(fetched.messages[0]!.content).toEqual({ type: "text", text: "Review PR #42" });

		await pair.server.send({ jsonrpc: "2.0", method: "notifications/prompts/list_changed" });
		await new Promise((r) => setTimeout(r, 10));
		expect(changed).toBe(1);

		await client.close();
	});
});
