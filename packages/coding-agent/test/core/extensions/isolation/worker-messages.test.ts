import { describe, expect, it } from "vitest";
import { parseWorkerMessage } from "../../../../src/core/extensions/isolation/worker-messages.ts";

describe("parseWorkerMessage", () => {
	it.each([
		[{ kind: "ready" }],
		[{ kind: "init_error", message: "boom", stack: undefined }],
		[{ kind: "init_error", message: "boom", stack: "at x" }],
		[{ kind: "register_handler", event: "tool_call", handlerId: "h_1" }],
		[{ kind: "unregister_handler", event: "tool_call", handlerId: "h_1" }],
		[
			{
				kind: "register_tool",
				name: "t",
				label: "T",
				description: "d",
				parameters: { type: "object" },
				exposure: undefined,
			},
		],
		[{ kind: "unregister_tool", name: "t" }],
		[{ kind: "register_command", name: "c", description: undefined }],
		[{ kind: "unregister_command", name: "c" }],
		[{ kind: "register_flag", name: "f", flagType: "string", description: "d", defaultValue: "x" }],
		[{ kind: "register_flag", name: "f", flagType: "boolean", description: undefined, defaultValue: undefined }],
		[{ kind: "unregister_flag", name: "f" }],
		[{ kind: "op_call", callId: 1, op: "op:fs.read", args: { path: "/x" } }],
		[{ kind: "rpc_result", callId: 1, ok: true, value: 3 }],
		[{ kind: "rpc_result", callId: 1, ok: false, error: "nope" }],
	])("accepts a well-formed message: %j", (message) => {
		expect(parseWorkerMessage(message)).toEqual(message);
	});

	it.each([
		["a string", "ready"],
		["null", null],
		["an array", []],
		["an unknown kind", { kind: "shutdown" }],
		["a missing kind", { name: "t" }],
		["init_error without a message", { kind: "init_error" }],
		["register_handler with a numeric id", { kind: "register_handler", event: "e", handlerId: 1 }],
		[
			"register_tool with a string schema",
			{ kind: "register_tool", name: "t", label: "T", description: "d", parameters: "x" },
		],
		[
			"register_tool with an array schema",
			{ kind: "register_tool", name: "t", label: "T", description: "d", parameters: [] },
		],
		[
			"register_tool with a numeric exposure",
			{ kind: "register_tool", name: "t", label: "T", description: "d", parameters: {}, exposure: 1 },
		],
		["unregister_tool without a name", { kind: "unregister_tool" }],
		["register_command with a numeric description", { kind: "register_command", name: "c", description: 1 }],
		["register_flag with an unknown type", { kind: "register_flag", name: "f", flagType: "number" }],
		[
			"register_flag with a numeric default",
			{ kind: "register_flag", name: "f", flagType: "string", defaultValue: 1 },
		],
		["op_call with a string call id", { kind: "op_call", callId: "1", op: "op:x" }],
		["rpc_result without ok", { kind: "rpc_result", callId: 1 }],
		["a failed rpc_result without an error", { kind: "rpc_result", callId: 1, ok: false }],
		["rpc_result with a string call id", { kind: "rpc_result", callId: "1", ok: true }],
	])("rejects %s", (_label, message) => {
		expect(parseWorkerMessage(message)).toBeUndefined();
	});
});
