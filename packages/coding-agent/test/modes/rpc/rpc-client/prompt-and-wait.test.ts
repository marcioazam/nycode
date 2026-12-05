import { describe, expect, it, vi } from "vitest";
import type { JsonAgentSessionEvent } from "../../../../src/modes/json-event.ts";
import { RpcClient } from "../../../../src/modes/rpc/client/rpc-client.ts";

type RpcClientTestAccess = {
	send: (command: { type: string }) => Promise<unknown>;
	handleLine: (line: string) => void;
	eventListeners: Array<(event: JsonAgentSessionEvent) => void>;
};

describe("RpcClient promptAndWait", () => {
	it("resolves promptly with collected events when prompt disposition is handled", async () => {
		const client = new RpcClient();
		const access = client as unknown as RpcClientTestAccess;
		const customEvent = { type: "queue_update", steering: [], followUp: [] } as JsonAgentSessionEvent;

		access.send = vi.fn(async () => {
			access.handleLine(JSON.stringify(customEvent));
			return {
				type: "response",
				command: "prompt",
				success: true,
				data: { disposition: "handled" },
			};
		});

		const events = await client.promptAndWait("/handled-command", undefined, 100);

		expect(events).toEqual([customEvent]);
		expect(access.eventListeners).toHaveLength(0);
	});

	it("waits for agent_settled when prompt disposition is started", async () => {
		const client = new RpcClient();
		const access = client as unknown as RpcClientTestAccess;
		const startEvent = { type: "agent_start" } as JsonAgentSessionEvent;
		const settledEvent = { type: "agent_settled" } as JsonAgentSessionEvent;

		access.send = vi.fn(async () => {
			setTimeout(() => {
				access.handleLine(JSON.stringify(startEvent));
				access.handleLine(JSON.stringify(settledEvent));
			}, 10);
			return {
				type: "response",
				command: "prompt",
				success: true,
				data: { disposition: "started" },
			};
		});

		const events = await client.promptAndWait("hello", undefined, 500);

		expect(events).toEqual([startEvent, settledEvent]);
		expect(access.eventListeners).toHaveLength(0);
	});

	it("cleans up the event collector when prompt rejects", async () => {
		const client = new RpcClient();
		const access = client as unknown as RpcClientTestAccess;
		access.send = vi.fn(async () => ({
			type: "response",
			command: "prompt",
			success: false,
			error: "No API key",
		}));

		await expect(client.promptAndWait("hello", undefined, 50)).rejects.toThrow("No API key");
		expect(access.eventListeners).toHaveLength(0);
	});
});
