// Delta requests against the previous response held by a cached WebSocket.

import type { ResponseInput } from "openai/resources/responses/responses.js";
import { orderResponsesRequestPayload } from "../../openai/responses/request-payload.ts";
import type { RequestBody } from "../codex-types.ts";
import type { CachedWebSocketConnection, CachedWebSocketContinuationState } from "./websocket-session-pool.ts";

// max_output_tokens only limits the new response: the clamp to the context window changes it as the input grows,
// and OpenAI applies a changed limit to a continued response (#12444).
function requestBodyWithoutInput(body: RequestBody): RequestBody {
	const {
		input: _input,
		previous_response_id: _previousResponseId,
		max_output_tokens: _maxOutputTokens,
		...rest
	} = body;
	return rest;
}

function responseInputsEqual(a: ResponseInput | undefined, b: ResponseInput | undefined): boolean {
	return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function requestBodiesMatchExceptInput(a: RequestBody, b: RequestBody): boolean {
	return JSON.stringify(requestBodyWithoutInput(a)) === JSON.stringify(requestBodyWithoutInput(b));
}

function getCachedWebSocketInputDelta(
	body: RequestBody,
	continuation: CachedWebSocketContinuationState,
): ResponseInput | undefined {
	if (!requestBodiesMatchExceptInput(body, continuation.lastRequestBody)) {
		return undefined;
	}

	const currentInput = body.input ?? [];
	const baseline = [...(continuation.lastRequestBody.input ?? []), ...continuation.lastResponseItems];
	if (currentInput.length < baseline.length) {
		return undefined;
	}

	const prefix = currentInput.slice(0, baseline.length);
	if (!responseInputsEqual(prefix, baseline)) {
		return undefined;
	}

	return currentInput.slice(baseline.length);
}

export function buildCachedWebSocketRequestBody(entry: CachedWebSocketConnection, body: RequestBody): RequestBody {
	const continuation = entry.continuation;
	if (!continuation) {
		return body;
	}

	const delta = getCachedWebSocketInputDelta(body, continuation);
	if (!delta || !continuation.lastResponseId) {
		entry.continuation = undefined;
		return body;
	}

	return orderResponsesRequestPayload({
		...body,
		previous_response_id: continuation.lastResponseId,
		input: delta,
	});
}
