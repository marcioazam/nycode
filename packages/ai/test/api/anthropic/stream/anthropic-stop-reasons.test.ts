import { describe, expect, it } from "vitest";
import { stream as streamAnthropic } from "../../../../src/api/anthropic/anthropic-messages.ts";
import {
	bodyFromChunks,
	context,
	encodeSse,
	fakeClient,
	fullReply,
	model,
	sseResponse,
} from "./anthropic-stream-fixtures.ts";

async function runWithStopReason(stopReason: string) {
	const body = bodyFromChunks([encodeSse(fullReply(stopReason))]);
	return streamAnthropic(model, context, { client: fakeClient(sseResponse(body)) }).result();
}

describe("Anthropic stop reasons", () => {
	it.each([
		["end_turn", "stop"],
		["stop_sequence", "stop"],
		["max_tokens", "length"],
		["tool_use", "toolUse"],
		["pause_turn", "stop"],
	] as const)("maps %s to %s", async (raw, mapped) => {
		const result = await runWithStopReason(raw);
		expect(result.stopReason).toBe(mapped);
		expect(result.rawStopReason).toBe(raw);
		expect(result.errorMessage).toBeUndefined();
	});

	// Both values are in the SDK's BetaStopReason: a valid reply must not turn into "Unhandled stop reason".
	it("treats a reply cut short by the context window as a length stop and keeps its content", async () => {
		const result = await runWithStopReason("model_context_window_exceeded");
		expect(result.stopReason).toBe("length");
		expect(result.rawStopReason).toBe("model_context_window_exceeded");
		expect(result.errorMessage).toBeUndefined();
		expect(result.content).toEqual([{ type: "text", text: "Hello" }]);
	});

	it("treats the pause after server-side compaction as a stop", async () => {
		const result = await runWithStopReason("compaction");
		expect(result.stopReason).toBe("stop");
		expect(result.rawStopReason).toBe("compaction");
		expect(result.errorMessage).toBeUndefined();
	});

	it("fails on a stop reason it does not know", async () => {
		const result = await runWithStopReason("brand_new_reason");
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/Unhandled stop reason: brand_new_reason/);
	});
});
