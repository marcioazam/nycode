/**
 * Messages an isolated extension's worker sends to the host. The worker runs third-party code, so every message is
 * untrusted input: `parseWorkerMessage` checks the shape before the host acts on it.
 */

export type WorkerToHostRpc =
	| { kind: "ready" }
	| { kind: "init_error"; message: string; stack?: string | undefined }
	| { kind: "register_handler"; event: string; handlerId: string }
	| { kind: "unregister_handler"; event: string; handlerId: string }
	| {
			kind: "register_tool";
			name: string;
			label: string;
			description: string;
			parameters: Record<string, unknown>;
			exposure?: string | undefined;
	  }
	| { kind: "unregister_tool"; name: string }
	| { kind: "register_command"; name: string; description?: string | undefined }
	| { kind: "unregister_command"; name: string }
	| {
			kind: "register_flag";
			name: string;
			flagType: "boolean" | "string";
			description?: string | undefined;
			defaultValue?: boolean | string | undefined;
	  }
	| { kind: "unregister_flag"; name: string }
	| { kind: "op_call"; callId: number; op: string; args: unknown }
	| { kind: "rpc_result"; callId: number; ok: true; value: unknown }
	| { kind: "rpc_result"; callId: number; ok: false; error: string; stack?: string | undefined };

type Fields = Record<string, unknown>;

const isString = (value: unknown): value is string => typeof value === "string";
const isOptString = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";
const isOptBoolOrString = (value: unknown): value is boolean | string | undefined =>
	value === undefined || typeof value === "boolean" || typeof value === "string";
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The message when it is one the worker protocol defines with well-typed fields, otherwise `undefined`. */
export function parseWorkerMessage(raw: unknown): WorkerToHostRpc | undefined {
	if (!isPlainObject(raw)) return undefined;
	const m: Fields = raw;
	switch (m.kind) {
		case "ready":
			return { kind: "ready" };
		case "init_error":
			return isString(m.message) && isOptString(m.stack)
				? { kind: "init_error", message: m.message, stack: m.stack }
				: undefined;
		case "register_handler":
		case "unregister_handler":
			return isString(m.event) && isString(m.handlerId)
				? { kind: m.kind, event: m.event, handlerId: m.handlerId }
				: undefined;
		case "register_tool":
			return isString(m.name) &&
				isString(m.label) &&
				isString(m.description) &&
				isPlainObject(m.parameters) &&
				isOptString(m.exposure)
				? {
						kind: "register_tool",
						name: m.name,
						label: m.label,
						description: m.description,
						parameters: m.parameters,
						exposure: m.exposure,
					}
				: undefined;
		case "unregister_tool":
		case "unregister_command":
		case "unregister_flag":
			return isString(m.name) ? { kind: m.kind, name: m.name } : undefined;
		case "register_command":
			return isString(m.name) && isOptString(m.description)
				? { kind: "register_command", name: m.name, description: m.description }
				: undefined;
		case "register_flag":
			return isString(m.name) &&
				(m.flagType === "boolean" || m.flagType === "string") &&
				isOptString(m.description) &&
				isOptBoolOrString(m.defaultValue)
				? {
						kind: "register_flag",
						name: m.name,
						flagType: m.flagType,
						description: m.description,
						defaultValue: m.defaultValue,
					}
				: undefined;
		case "op_call":
			return typeof m.callId === "number" && isString(m.op)
				? { kind: "op_call", callId: m.callId, op: m.op, args: m.args }
				: undefined;
		case "rpc_result":
			if (typeof m.callId !== "number") return undefined;
			if (m.ok === true) return { kind: "rpc_result", callId: m.callId, ok: true, value: m.value };
			if (m.ok === false && isString(m.error) && isOptString(m.stack)) {
				return {
					kind: "rpc_result",
					callId: m.callId,
					ok: false,
					error: m.error,
					stack: m.stack,
				};
			}
			return undefined;
		default:
			return undefined;
	}
}
