import { describe, expect, it } from "vitest";
import {
	type ElicitationCreateParams,
	type JsonRpcRequest,
	type JsonRpcResponse,
	LATEST_PROTOCOL_VERSION,
	McpClient,
} from "../../src/index.ts";
import { createInMemoryTransportPair } from "../../src/testing/index.ts";

describe("MCP Elicitation protocol", () => {
	it("announces elicitation capabilities and handles server-initiated elicitation/create", async () => {
		const pair = createInMemoryTransportPair();
		let seenCaps: Record<string, unknown> | undefined;
		let elicitationResponse: JsonRpcResponse | undefined;
		const receivedParams: ElicitationCreateParams[] = [];

		pair.server.onMessage((msg) => {
			if ("id" in msg && "method" in msg) {
				const req = msg as JsonRpcRequest;
				if (req.method === "initialize") {
					seenCaps = (req.params as Record<string, unknown>)?.capabilities as Record<string, unknown>;
					void pair.server.send({
						jsonrpc: "2.0",
						id: req.id,
						result: {
							protocolVersion: LATEST_PROTOCOL_VERSION,
							capabilities: { tools: {} },
							serverInfo: { name: "elicit-srv", version: "1.0.0" },
						},
					});
				}
			} else if ("id" in msg && ("result" in msg || "error" in msg)) {
				elicitationResponse = msg as JsonRpcResponse;
			}
		});
		await pair.server.start();

		const client = new McpClient({
			name: "nycode",
			version: "1.0.0",
			onElicitation: async (params) => {
				receivedParams.push(params);
				return { action: "accept", content: { confirm: true } };
			},
		});
		await client.connect(pair.client);
		expect(seenCaps?.elicitation).toEqual({ form: {}, url: {} });

		await pair.server.send({
			jsonrpc: "2.0",
			id: 99,
			method: "elicitation/create",
			params: {
				mode: "form",
				message: "Confirm deployment",
				requestedSchema: { type: "object", properties: { confirm: { type: "boolean" } } },
			},
		});
		await new Promise((r) => setTimeout(r, 20));

		expect(receivedParams).toHaveLength(1);
		expect(receivedParams[0]!.message).toBe("Confirm deployment");
		expect(elicitationResponse && "result" in elicitationResponse ? elicitationResponse.result : undefined).toEqual({
			action: "accept",
			content: { confirm: true },
		});

		await client.close();
	});
});
