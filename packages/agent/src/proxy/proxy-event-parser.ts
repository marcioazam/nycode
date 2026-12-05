// The wire events of a proxy response. The server is another process, so each `data:` payload is checked here
// before the stream reader trusts its shape.

import type { AssistantMessage, StopReason, ToolCall } from "@nycode/ai";

/**
 * Proxy event types - server sends these with partial field stripped to reduce bandwidth.
 */
export type ProxyAssistantMessageEvent =
	| { type: "start" }
	| { type: "text_start"; contentIndex: number }
	| { type: "text_delta"; contentIndex: number; delta: string }
	| { type: "text_end"; contentIndex: number; contentSignature?: string }
	| { type: "thinking_start"; contentIndex: number }
	| { type: "thinking_delta"; contentIndex: number; delta: string }
	| { type: "thinking_end"; contentIndex: number; contentSignature?: string }
	| { type: "toolcall_start"; contentIndex: number; id: string; toolName: string }
	| { type: "toolcall_delta"; contentIndex: number; delta: string }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }
	| {
			type: "done";
			reason: Extract<StopReason, "stop" | "length" | "toolUse">;
			usage: AssistantMessage["usage"];
			providerThinkingLevel?: string;
	  }
	| {
			type: "error";
			reason: Extract<StopReason, "aborted" | "error">;
			errorMessage?: string;
			usage: AssistantMessage["usage"];
			providerThinkingLevel?: string;
	  };

type WireRecord = Record<string, unknown>;

export function isWireRecord(value: unknown): value is WireRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(type: string, detail: string): Error {
	return new Error(`Malformed proxy event "${type}": ${detail}`);
}

function stringField(event: WireRecord, type: string, name: string): string {
	const value = event[name];
	if (typeof value !== "string") throw malformed(type, `${name} must be a string`);
	return value;
}

function optionalStringField(event: WireRecord, type: string, name: string): string | undefined {
	const value = event[name];
	if (value !== undefined && typeof value !== "string") throw malformed(type, `${name} must be a string when present`);
	return value;
}

function contentIndexField(event: WireRecord, type: string): number {
	const value = event.contentIndex;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
		throw malformed(type, "contentIndex must be a non-negative integer");
	}
	return value;
}

function isNumberRecord(value: unknown, names: readonly string[]): value is WireRecord {
	return isWireRecord(value) && names.every((name) => typeof value[name] === "number");
}

function isUsage(value: unknown): value is AssistantMessage["usage"] {
	return (
		isNumberRecord(value, ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) &&
		isNumberRecord(value.cost, ["input", "output", "cacheRead", "cacheWrite", "total"])
	);
}

function usageField(event: WireRecord, type: string): AssistantMessage["usage"] {
	const value = event.usage;
	if (!isUsage(value)) throw malformed(type, "usage must carry the token counts and their cost");
	return value;
}

function isToolCall(value: unknown): value is ToolCall {
	return (
		isWireRecord(value) &&
		value.type === "toolCall" &&
		typeof value.id === "string" &&
		typeof value.name === "string" &&
		isWireRecord(value.arguments)
	);
}

/**
 * The event of one `data:` payload. Returns undefined for an event type this client does not know (a newer
 * server); throws for text that is not JSON and for a known event with a wrong shape.
 */
export function parseProxyEvent(data: string): ProxyAssistantMessageEvent | undefined {
	let payload: unknown;
	try {
		payload = JSON.parse(data);
	} catch {
		throw new Error("Malformed proxy event: the payload is not JSON");
	}
	if (!isWireRecord(payload) || typeof payload.type !== "string") {
		throw new Error("Malformed proxy event: the payload is not an object with a type");
	}
	const type = payload.type;
	switch (type) {
		case "start":
			return { type };
		case "text_start":
		case "thinking_start":
			return { type, contentIndex: contentIndexField(payload, type) };
		case "text_delta":
		case "thinking_delta":
		case "toolcall_delta":
			return { type, contentIndex: contentIndexField(payload, type), delta: stringField(payload, type, "delta") };
		case "text_end":
		case "thinking_end": {
			const contentSignature = optionalStringField(payload, type, "contentSignature");
			return {
				type,
				contentIndex: contentIndexField(payload, type),
				...(contentSignature === undefined ? {} : { contentSignature }),
			};
		}
		case "toolcall_start":
			return {
				type,
				contentIndex: contentIndexField(payload, type),
				id: stringField(payload, type, "id"),
				toolName: stringField(payload, type, "toolName"),
			};
		case "toolcall_end": {
			const toolCall = payload.toolCall;
			if (!isToolCall(toolCall)) throw malformed(type, "toolCall must carry an id, a name and arguments");
			return { type, contentIndex: contentIndexField(payload, type), toolCall };
		}
		case "done": {
			const reason = payload.reason;
			if (reason !== "stop" && reason !== "length" && reason !== "toolUse") {
				throw malformed(type, "reason must be stop, length or toolUse");
			}
			const providerThinkingLevel = optionalStringField(payload, type, "providerThinkingLevel");
			return {
				type,
				reason,
				usage: usageField(payload, type),
				...(providerThinkingLevel === undefined ? {} : { providerThinkingLevel }),
			};
		}
		case "error": {
			const reason = payload.reason;
			if (reason !== "aborted" && reason !== "error") throw malformed(type, "reason must be aborted or error");
			const errorMessage = optionalStringField(payload, type, "errorMessage");
			const providerThinkingLevel = optionalStringField(payload, type, "providerThinkingLevel");
			return {
				type,
				reason,
				usage: usageField(payload, type),
				...(errorMessage === undefined ? {} : { errorMessage }),
				...(providerThinkingLevel === undefined ? {} : { providerThinkingLevel }),
			};
		}
		default:
			return undefined;
	}
}
