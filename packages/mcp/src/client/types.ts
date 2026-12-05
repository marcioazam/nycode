import type { JsonRpcId } from "../protocol/jsonrpc.ts";
import type {
	ClientCapabilities,
	ElicitationCreateParams,
	ElicitationResult,
	Implementation,
	LoggingLevel,
	McpProtocolMode,
	ProgressNotification,
	Root,
	SubscriptionFilter,
	SupportedProtocolVersion,
} from "../protocol/types.ts";

export const DEFAULT_MAX_LIST_ITEMS = 5_000;

export type ClientState = "idle" | "connecting" | "connected" | "closed";
export type NotificationListener = (params: unknown) => void;
export type ErrorListener = (error: Error) => void;
export type CloseListener = () => void;
export type RequestHandler = (params: unknown, context: { signal: AbortSignal }) => unknown | Promise<unknown>;

export type ElicitationHandler = (
	params: ElicitationCreateParams,
	context: { signal: AbortSignal },
) => ElicitationResult | Promise<ElicitationResult>;

export interface McpClientOptions extends Implementation {
	capabilities?: ClientCapabilities;
	/** Version the `initialize` handshake asks for. Default: `LATEST_PROTOCOL_VERSION`. */
	protocolVersion?: SupportedProtocolVersion;
	/** How the protocol is picked (see {@link McpProtocolMode}). Default: `auto`. */
	protocol?: McpProtocolMode;
	/**
	 * Servers on the stateless revision send log messages (`notifications/message`) only for requests
	 * that name a level, so every such request names this one. Without it, they send none.
	 */
	logLevel?: LoggingLevel;
	requestTimeoutMs?: number;
	/** Maximum total items returned across all pages of a list request. Default: 5000. */
	maxListItems?: number;
	/** Timeout of the request that opens the connection (`initialize` or `server/discover`). Default: `requestTimeoutMs`. */
	connectTimeoutMs?: number;
	roots?: readonly Root[] | (() => readonly Root[] | Promise<readonly Root[]>);
	onElicitation?: ElicitationHandler;
}

/**
 * Answers a result whose `resultType` an MCP extension defines (`upload_required`, say) and returns the
 * `requestState` to send the request again with. Throwing fails the request without sending it again.
 */
export type McpExtensionResultHandler = (
	/** The whole result, including `resultType`, as the server sent it (unchecked). */
	result: Record<string, unknown>,
	context: { signal: AbortSignal },
) => Promise<{ requestState: string }>;

export interface McpRequestOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
	/** Maximum total items returned across all pages of a paginated list request. */
	maxItems?: number;
	onProgress?: (progress: ProgressNotification) => void;
	onExtensionResult?: McpExtensionResultHandler;
}

/** An open `subscriptions/listen` stream of a server on the stateless revision. */
export interface McpSubscription {
	/** The notification types the server agreed to send. */
	readonly notifications: SubscriptionFilter;
	/**
	 * Settles when the subscription ends: resolves when the server ended it or `close()` was called,
	 * rejects when the connection or the stream failed.
	 */
	readonly closed: Promise<void>;
	close(): void;
}

/**
 * `connect()` failed after the server rejected `initialize`: `server/discover` on the same connection
 * failed too. Some stdio servers that only speak the stateless revision exit after rejecting
 * `initialize`, or refuse it on a process that saw `initialize`; a new process connected with
 * `protocol: "2026-07-28"` may still work.
 */
export class McpInitializeRejectedError extends Error {
	/** The server's answer to `initialize`. */
	readonly rejection: unknown;
	/** Why `server/discover` failed. */
	readonly discoverError: unknown;

	constructor(message: string, rejection: unknown, discoverError: unknown) {
		super(message);
		this.name = "McpInitializeRejectedError";
		this.rejection = rejection;
		this.discoverError = discoverError;
	}
}

export interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (reason: unknown) => void;
	timeoutMs: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	signal: AbortSignal | undefined;
	onAbort: () => void;
	/** Aborted when the request settles, so the transport does not dispatch (or retry) it afterwards. */
	sendController: AbortController;
	cancellable: boolean;
	onProgress: ((progress: ProgressNotification) => void) | undefined;
	progressToken: JsonRpcId | undefined;
}
