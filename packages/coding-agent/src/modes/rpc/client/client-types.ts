// Public types of the RPC client: its options, handlers and events.
import type { JsonAgentSessionEvent } from "../../json-event.ts";
import type {
	RpcCommand,
	RpcControlRequestPayload,
	RpcControlResponsePayload,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcInitializeCapabilities,
	RpcPromptErrorEvent,
} from "../rpc-types.ts";

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type RpcCommandBody = DistributiveOmit<RpcCommand, "id">;

export type RpcUIHandler = (
	request: RpcExtensionUIRequest,
	signal: AbortSignal,
) => Promise<RpcExtensionUIResponse | undefined> | RpcExtensionUIResponse | undefined;

export type RpcControlHandler = (
	request: RpcControlRequestPayload,
	signal: AbortSignal,
) => Promise<RpcControlResponsePayload> | RpcControlResponsePayload;

export interface RpcClientOptions {
	/** Path to the CLI entry point (default: `dist/cli.js`) */
	cliPath?: string;
	/** Working directory for the agent */
	cwd?: string;
	/** Environment variables */
	env?: Record<string, string>;
	/** Provider to use */
	provider?: string;
	/** Model ID to use */
	model?: string;
	/** Additional CLI arguments */
	args?: string[];
	/** Default request timeout in milliseconds (default: 30_000) */
	requestTimeoutMs?: number;
	/** Timeout for the `initialize` handshake in milliseconds (defaults to `requestTimeoutMs`) */
	initializeTimeoutMs?: number;
	/** Skip the v2 `initialize` handshake during `start()` (v1 compatibility) */
	skipInitialize?: boolean;
	/** Capabilities advertised in the `initialize` handshake */
	capabilities?: RpcInitializeCapabilities;
	/** Async handler for `extension_ui_request` dialogs/notifications (auto-cancels dialogs if omitted) */
	uiHandler?: RpcUIHandler;
	/** Async handler for `control_request` callbacks (`can_use_tool`, `hook_callback`; fail-closed if omitted) */
	controlHandler?: RpcControlHandler;
}

export interface ModelInfo {
	provider: string;
	id: string;
	contextWindow: number;
	reasoning: boolean;
}

export interface RpcRequestOptions {
	/** Optional AbortSignal cancelling the pending RPC request wait immediately. */
	signal?: AbortSignal;
	/** Per-request timeout in milliseconds; 0 waits without one. Default: the client's `requestTimeoutMs`, else 30_000. */
	timeoutMs?: number;
}

export type RpcClientEvent = JsonAgentSessionEvent | RpcPromptErrorEvent | RpcExtensionUIRequest;
export type RpcEventListener = (event: RpcClientEvent) => void;
