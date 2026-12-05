// The host's control_response decides tool permissions, so a malformed one must fail closed.
import { describe, expect, it, vi } from "vitest";
import { RpcControlPlane } from "../../../../src/modes/rpc/rpc-control.ts";
import type { RpcControlRequest, RpcControlResponse } from "../../../../src/modes/rpc/rpc-types.ts";
import { parseControlResponsePayload } from "../../../../src/modes/rpc/server/control-response.ts";

vi.mock("../../../../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));

// A host answer as it comes off the wire: the `response` field is not checked by the type system.
function wireResponse(requestId: string, response: unknown): RpcControlResponse {
	return { type: "control_response", request_id: requestId, response } as unknown as RpcControlResponse;
}

async function ask(response: unknown) {
	const sent: RpcControlRequest[] = [];
	const plane = new RpcControlPlane((request) => sent.push(request));
	const answer = plane.sendControlRequest({
		kind: "can_use_tool",
		toolName: "bash",
		input: {},
		toolCallId: "t1",
		reason: "test",
	});
	const request = sent[0];
	if (!request) throw new Error("no control_request was sent");
	plane.handleControlResponse(wireResponse(request.request_id, response));
	return answer;
}

describe("control_response validation", () => {
	it.each([
		{ name: "a missing response", response: undefined },
		{ name: "a null response", response: null },
		{ name: "an array response", response: [] },
		{ name: "an unknown kind", response: { kind: "maybe" } },
		{ name: "an allow with a non-object updatedInput", response: { kind: "allow", updatedInput: "rm -rf /" } },
		{ name: "an allow with an array updatedInput", response: { kind: "allow", updatedInput: [] } },
		{ name: "a deny with a non-boolean interrupt", response: { kind: "deny", message: "no", interrupt: "yes" } },
		{ name: "a hook_result with a non-boolean block", response: { kind: "hook_result", block: "true" } },
	])("resolves $name to an error payload", async ({ response }) => {
		const answer = await ask(response);

		expect(answer).toMatchObject({ kind: "error", error: expect.stringContaining("Malformed control response") });
	});

	it.each([
		{ kind: "allow" },
		{ kind: "allow", updatedInput: { command: "ls" }, additionalContext: "ok" },
		{ kind: "deny", message: "no", interrupt: true },
		{ kind: "deny" },
		{ kind: "hook_result", block: true, reason: "r", suppressOutput: false },
		{ kind: "error", error: "host failed" },
	])("keeps the valid payload %j as the host sent it", async (payload) => {
		expect(await ask(payload)).toEqual(payload);
	});

	it("rejects a payload that is not an object without throwing", () => {
		for (const payload of [undefined, null, 7, "allow", []]) {
			expect(parseControlResponsePayload(payload).kind).toBe("error");
		}
	});
});
