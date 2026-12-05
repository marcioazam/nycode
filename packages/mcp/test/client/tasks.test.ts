import { describe, expect, it } from "vitest";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION, McpClient, McpError } from "../../src/index.ts";
import { createInMemoryTransportPair } from "../../src/testing/index.ts";

describe("MCP Tasks protocol (2025-11-25)", () => {
	it("supports createToolTask, getTask, updateTask, getTaskResult, and cancelTask", async () => {
		const pair = createInMemoryTransportPair();
		const handlers = new Map<string, (req: JsonRpcRequest) => unknown>();
		pair.server.onMessage((msg) => {
			if (!("id" in msg) || !("method" in msg)) return;
			const req = msg as JsonRpcRequest;
			const h = handlers.get(req.method);
			queueMicrotask(async () => {
				if (!h) {
					await pair.server.send({
						jsonrpc: "2.0",
						id: req.id,
						error: { code: -32601, message: `Unknown ${req.method}` },
					});
					return;
				}
				await pair.server.send({ jsonrpc: "2.0", id: req.id, result: await h(req) });
			});
		});
		await pair.server.start();

		let status: "working" | "input_required" | "completed" | "cancelled" = "working";
		handlers.set("initialize", () => ({
			protocolVersion: LATEST_PROTOCOL_VERSION,
			capabilities: { tools: {}, tasks: {} },
			serverInfo: { name: "task-srv", version: "1.0.0" },
		}));
		handlers.set("tools/call", (req) => {
			const params = req.params as Record<string, unknown>;
			expect(params.task).toBeDefined();
			return {
				task: { taskId: "task-1", status, pollIntervalMs: 250 },
			};
		});
		handlers.set("tasks/get", () => {
			if (status === "working") status = "input_required";
			return {
				taskId: "task-1",
				status,
				pollIntervalMs: 250,
				...(status === "input_required" ? { inputRequest: { mode: "form", message: "Enter token" } } : {}),
			};
		});
		handlers.set("tasks/update", () => {
			status = "completed";
			return { taskId: "task-1", status };
		});
		handlers.set("tasks/result", () => ({
			content: [{ type: "text", text: "export finished" }],
		}));
		handlers.set("tasks/cancel", () => {
			status = "cancelled";
			return { taskId: "task-1", status };
		});

		const client = new McpClient({ name: "nycode", version: "1.0.0" });
		const init = await client.connect(pair.client);
		expect(init.protocolVersion).toBe("2025-11-25");

		const created = await client.createToolTask("long_export", { id: 7 }, { pollIntervalMs: 250 });
		expect(created.task.taskId).toBe("task-1");
		expect(created.task.status).toBe("working");

		const polled = await client.getTask("task-1");
		expect(polled.status).toBe("input_required");
		expect(polled.inputRequest?.message).toBe("Enter token");

		const updated = await client.updateTask("task-1", { elicitation: { action: "accept", content: { ok: true } } });
		expect(updated.status).toBe("completed");

		const result = await client.getTaskResult("task-1");
		expect(result.content).toEqual([{ type: "text", text: "export finished" }]);

		const cancelled = await client.cancelTask("task-1");
		expect(cancelled.status).toBe("cancelled");

		await client.close();
	});

	it("gracefully negotiates 2025-11-25 with older servers", async () => {
		const pair = createInMemoryTransportPair();
		pair.server.onMessage((msg) => {
			if (!("id" in msg) || !("method" in msg)) return;
			const req = msg as JsonRpcRequest;
			if (req.method === "initialize") {
				void pair.server.send({
					jsonrpc: "2.0",
					id: req.id,
					result: {
						protocolVersion: "2025-11-25",
						capabilities: { tools: {} },
						serverInfo: { name: "old-srv", version: "1.0.0" },
					},
				});
			} else {
				throw new McpError(-32601, "unexpected");
			}
		});
		await pair.server.start();
		const client = new McpClient({ name: "nycode", version: "1.0.0" });
		const res = await client.connect(pair.client);
		expect(res.protocolVersion).toBe("2025-11-25");
		await client.close();
	});
});
