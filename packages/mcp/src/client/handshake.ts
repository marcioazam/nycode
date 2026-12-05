import { McpError, toError } from "../protocol/jsonrpc.ts";
import { type StatelessRequestMeta, validateDiscoverResult } from "../protocol/stateless.ts";
import {
	type Implementation,
	type InitializeResult,
	LATEST_PROTOCOL_VERSION,
	type ServerCapabilities,
	STATELESS_PROTOCOL_VERSION,
	SUPPORTED_PROTOCOL_VERSIONS,
} from "../protocol/types.ts";
import { validateInitializeResult } from "../server-result-validation.ts";
import type { McpTransport } from "../transports/transport.ts";
import {
	DISCOVER_AFTER_INITIALIZE_TIMEOUT_MS,
	initializeRejection,
	isConnectionLost,
	resolveEnvProtocolMode,
	resolveEnvProtocolVersion,
	StatelessInitializeError,
} from "./stateless-helpers.ts";
import { type McpClientOptions, McpInitializeRejectedError, type McpRequestOptions } from "./types.ts";

export interface HandshakeResult {
	readonly initializeResult: InitializeResult;
	readonly stateless: boolean;
	readonly protocolVersion: string;
	readonly serverInfo: Implementation | undefined;
	readonly serverCapabilities: ServerCapabilities;
	readonly instructions: string | undefined;
}

export interface HandshakeChannel {
	readonly options: Readonly<McpClientOptions>;
	readonly meta: StatelessRequestMeta;
	readonly connectTimeoutMs: number;
	request(method: string, params: Record<string, unknown> | undefined, options: McpRequestOptions): Promise<unknown>;
	notify(method: string, params: Record<string, unknown> | undefined): Promise<void>;
	markStateless(): void;
}

/** Runs either `server/discover` directly (explicit stateless mode) or `initialize` with fallback to `server/discover`. */
export async function negotiateProtocol(transport: McpTransport, channel: HandshakeChannel): Promise<HandshakeResult> {
	if ((channel.options.protocol ?? resolveEnvProtocolMode()) === STATELESS_PROTOCOL_VERSION) {
		return discover(transport, channel, channel.connectTimeoutMs);
	}
	return initializeOrDiscover(transport, channel);
}

/**
 * `initialize` first, so servers of every earlier revision see what they always saw. Only a server
 * that rejects it is asked with `server/discover`. When that fails too, the error is an
 * {@link McpInitializeRejectedError} with the rejection's message, or with the message of
 * `server/discover` when the rejection proved a stateless server that is still there. Such a server
 * failing `server/discover` without answering it (sign-in required, say) fails with that error.
 */
async function initializeOrDiscover(transport: McpTransport, channel: HandshakeChannel): Promise<HandshakeResult> {
	try {
		return await initialize(transport, channel);
	} catch (error) {
		const rejection = error instanceof StatelessInitializeError ? "stateless" : initializeRejection(error);
		if (rejection === undefined) throw error;
		const timeoutMs =
			rejection === "stateless"
				? channel.connectTimeoutMs
				: Math.min(channel.connectTimeoutMs, DISCOVER_AFTER_INITIALIZE_TIMEOUT_MS);
		try {
			return await discover(transport, channel, timeoutMs);
		} catch (discoverError) {
			const answered = discoverError instanceof McpError;
			if (rejection === "stateless" && !answered && !isConnectionLost(discoverError)) throw discoverError;
			const message = rejection === "stateless" && answered ? discoverError.message : toError(error).message;
			throw new McpInitializeRejectedError(message, error, discoverError);
		}
	}
}

async function initialize(transport: McpTransport, channel: HandshakeChannel): Promise<HandshakeResult> {
	const result = validateInitializeResult(
		await channel.request(
			"initialize",
			{
				protocolVersion: channel.options.protocolVersion ?? resolveEnvProtocolVersion() ?? LATEST_PROTOCOL_VERSION,
				capabilities: channel.meta.clientCapabilities,
				clientInfo: channel.meta.clientInfo,
			},
			{ timeoutMs: channel.connectTimeoutMs },
		),
	);
	if (result.protocolVersion === STATELESS_PROTOCOL_VERSION) {
		throw new StatelessInitializeError("MCP server answered initialize with the stateless protocol revision");
	}
	if (!(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(result.protocolVersion)) {
		throw new Error(`MCP server selected unsupported protocol version ${result.protocolVersion}`);
	}
	transport.setProtocolVersion?.(result.protocolVersion);
	await channel.notify("notifications/initialized", undefined);
	return {
		initializeResult: result,
		stateless: false,
		protocolVersion: result.protocolVersion,
		serverInfo: result.serverInfo,
		serverCapabilities: result.capabilities,
		instructions: result.instructions,
	};
}

/** Speak the stateless revision: no handshake, `server/discover` tells what the server offers. */
async function discover(
	transport: McpTransport,
	channel: HandshakeChannel,
	timeoutMs: number,
): Promise<HandshakeResult> {
	channel.markStateless();
	transport.setProtocolVersion?.(STATELESS_PROTOCOL_VERSION);
	const { result, serverInfo } = validateDiscoverResult(
		await channel.request("server/discover", undefined, { timeoutMs }),
	);
	if (!result.supportedVersions.includes(STATELESS_PROTOCOL_VERSION)) {
		throw new Error(`MCP server supports none of this client's protocol versions: ${result.supportedVersions}`);
	}
	return {
		initializeResult: {
			protocolVersion: STATELESS_PROTOCOL_VERSION,
			capabilities: result.capabilities,
			serverInfo: serverInfo ?? { name: "", version: "" },
			...(result.instructions === undefined ? {} : { instructions: result.instructions }),
		},
		stateless: true,
		protocolVersion: STATELESS_PROTOCOL_VERSION,
		serverInfo,
		serverCapabilities: result.capabilities,
		instructions: result.instructions,
	};
}
