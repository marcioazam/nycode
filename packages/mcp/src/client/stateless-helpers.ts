import { McpConnectionClosedError, McpError } from "../protocol/jsonrpc.ts";
import { readStatelessResult, STATELESS_ERROR_CODES, type StatelessResult } from "../protocol/stateless.ts";
import {
	type InputRequest,
	type McpProtocolMode,
	STATELESS_PROTOCOL_VERSION,
	SUPPORTED_PROTOCOL_VERSIONS,
	type SupportedProtocolVersion,
} from "../protocol/types.ts";
import { invalid } from "../server-result-validation.ts";
import { jsonRpcErrorIn, McpHttpError } from "../transports/http/streamable-http.ts";
import type { McpRequestOptions, RequestHandler } from "./types.ts";

/**
 * Bounds `server/discover` after a rejected `initialize`. The server already answered once, so a
 * stateless server answers quickly; a legacy server that ignores the request must not hold up the error.
 */
export const DISCOVER_AFTER_INITIALIZE_TIMEOUT_MS = 10_000;

/**
 * Rounds of input a server may ask for before one request completes. Servers may ask again until they
 * have what they need; this bounds a server that never does.
 */
const MAX_INPUT_ROUNDS = 16;

/** Methods whose results may ask for input in MCP 2026-07-28 (multi round-trip requests). */
const INPUT_METHODS = new Set(["tools/call", "resources/read", "prompts/get"]);

/** `NYCODE_MCP_PROTOCOL_VERSION` naming a legacy revision: the version `initialize` asks for. */
export function resolveEnvProtocolVersion(): SupportedProtocolVersion | undefined {
	const raw = process.env.NYCODE_MCP_PROTOCOL_VERSION?.trim();
	if (!raw) return undefined;
	return (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(raw)
		? (raw as SupportedProtocolVersion)
		: undefined;
}

/** `NYCODE_MCP_PROTOCOL_VERSION=2026-07-28` speaks only the stateless revision, as `protocol: "2026-07-28"` does. */
export function resolveEnvProtocolMode(): McpProtocolMode | undefined {
	return process.env.NYCODE_MCP_PROTOCOL_VERSION?.trim() === STATELESS_PROTOCOL_VERSION
		? STATELESS_PROTOCOL_VERSION
		: undefined;
}

/**
 * What a failed `initialize` tells about the server. Servers that only speak the stateless revision
 * reject it with a JSON-RPC error, over HTTP with a 400: `stateless` when the error has a code only that
 * revision uses, `unknown` for other such rejections, and undefined for failures that are no answer
 * (timeouts, closed connections, authorization).
 */
export function initializeRejection(error: unknown): "stateless" | "unknown" | undefined {
	const code =
		error instanceof McpError
			? error.code
			: error instanceof McpHttpError && error.status === 400
				? jsonRpcErrorIn(error.body)?.code
				: null;
	if (code === null) return undefined;
	return code !== undefined && STATELESS_ERROR_CODES.includes(code) ? "stateless" : "unknown";
}

/** The connection closed under a request: the transport closed, or the stdio server was gone when written to. */
export function isConnectionLost(error: unknown): boolean {
	// Node's write errors are the trust boundary here: `code` is all they carry.
	return (
		error instanceof McpConnectionClosedError || (error instanceof Error && "code" in error && error.code === "EPIPE")
	);
}

/** Thrown for an `initialize` answered with the stateless revision, which has no handshake. */
export class StatelessInitializeError extends Error {}

async function answerInputRequests(
	requestHandlers: ReadonlyMap<string, RequestHandler>,
	requests: Record<string, InputRequest>,
	signal: AbortSignal,
): Promise<Record<string, unknown>> {
	const responses: Record<string, unknown> = {};
	for (const [key, request] of Object.entries(requests)) {
		const handler = requestHandlers.get(request.method);
		if (!handler) throw new Error(`MCP server asked for input this client does not provide: ${request.method}`);
		responses[key] = (await handler(request.params, { signal })) ?? {};
	}
	return responses;
}

/** The params that answer a result asking for more, which the request is sent again with. */
async function answerResult(
	requestHandlers: ReadonlyMap<string, RequestHandler>,
	method: string,
	result: Exclude<StatelessResult, { kind: "complete" }>,
	options: McpRequestOptions,
): Promise<Record<string, unknown>> {
	const signal = options.signal ?? new AbortController().signal;
	if (result.kind === "extension") {
		if (!options.onExtensionResult) throw invalid(`Unsupported MCP ${method} result type: ${result.resultType}`);
		const { requestState } = await options.onExtensionResult(result.result, { signal });
		return { requestState };
	}
	if (!INPUT_METHODS.has(method)) throw new Error(`MCP ${method} result asks for input, which it may not`);
	return {
		inputResponses: await answerInputRequests(requestHandlers, result.inputRequests, signal),
		...(result.requestState === undefined ? {} : { requestState: result.requestState }),
	};
}

/**
 * Runs a request on the stateless revision, answering input or extension results across rounds until complete.
 * Every attempt is a new JSON-RPC request.
 */
export async function runStatelessRequest(
	send: (params: Record<string, unknown>) => Promise<unknown>,
	requestHandlers: ReadonlyMap<string, RequestHandler>,
	method: string,
	params: Record<string, unknown> | undefined,
	options: McpRequestOptions,
): Promise<unknown> {
	let input: Record<string, unknown> = {};
	for (let round = 0; ; round++) {
		const result = readStatelessResult(method, await send({ ...params, ...input }));
		if (result.kind === "complete") return result.result;
		if (round + 1 >= MAX_INPUT_ROUNDS) {
			throw new Error(`MCP ${method} still asks for input after ${MAX_INPUT_ROUNDS} rounds`);
		}
		input = await answerResult(requestHandlers, method, result, options);
	}
}
