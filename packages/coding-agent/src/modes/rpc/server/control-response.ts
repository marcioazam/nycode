// Wire validation of a host's `control_response` payload: it decides tool permissions, so it fails closed.
import type { RpcControlResponsePayload } from "../rpc-types.ts";

const KINDS: ReadonlySet<unknown> = new Set(["allow", "deny", "hook_result", "error"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Each entry is [field, expected `typeof` or "record"]; an absent field is fine (the permission code has a default for it). */
const FIELD_TYPES: Readonly<Record<RpcControlResponsePayload["kind"], ReadonlyArray<[string, string]>>> = {
	allow: [
		["updatedInput", "record"],
		["additionalContext", "string"],
	],
	deny: [
		["message", "string"],
		["interrupt", "boolean"],
	],
	hook_result: [
		["block", "boolean"],
		["reason", "string"],
		["updatedInput", "record"],
		["additionalContext", "string"],
		["suppressOutput", "boolean"],
	],
	error: [["error", "string"]],
};

function fieldIsValid(value: unknown, type: string): boolean {
	if (value === undefined) return true;
	return type === "record" ? isRecord(value) : typeof value === type;
}

/**
 * The payload as the host sent it when its shape is valid, otherwise an `error` payload.
 * Without this a malformed answer (no `response`, an unknown `kind`, an `updatedInput` that is not an object)
 * reached the permission code unchecked.
 */
export function parseControlResponsePayload(payload: unknown): RpcControlResponsePayload {
	if (!isRecord(payload) || !KINDS.has(payload.kind)) {
		return { kind: "error", error: "Malformed control response: missing or unknown response.kind" };
	}
	const kind = payload.kind as RpcControlResponsePayload["kind"];
	for (const [field, type] of FIELD_TYPES[kind]) {
		if (!fieldIsValid(payload[field], type)) {
			return { kind: "error", error: `Malformed control response: ${kind}.${field} must be ${type}` };
		}
	}
	return payload as unknown as RpcControlResponsePayload;
}
