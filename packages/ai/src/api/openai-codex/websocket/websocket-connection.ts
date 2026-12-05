// WebSocket constructor lookup and connection with proxy, timeout and abort handling.

import type { ProviderEnv } from "../../../types/request-options.ts";
import { headersToRecord } from "../../../utils/http/headers.ts";
import { resolveHttpProxyUrlForTarget } from "../../../utils/http/node-http-proxy.ts";
import { toHeadersInstance } from "../response/response-header-values.ts";
import { extractWebSocketCloseError, extractWebSocketError } from "./websocket-errors.ts";

export const DEFAULT_WEBSOCKET_CONNECT_TIMEOUT_MS = 15_000;

type WebSocketEventType = "open" | "message" | "error" | "close";

export type WebSocketListener = (event: unknown) => void;

export interface WebSocketLike {
	close(code?: number, reason?: string): void;
	send(data: string): void;
	addEventListener(type: WebSocketEventType, listener: WebSocketListener): void;
	removeEventListener(type: WebSocketEventType, listener: WebSocketListener): void;
}

interface WebSocketInit {
	headers?: Record<string, string>;
	dispatcher?: unknown;
	proxy?: string;
	protocols?: string | string[];
}

type WebSocketConstructor = new (url: string, protocols?: string | string[] | WebSocketInit) => WebSocketLike;

let _cachedWebsocket: WebSocketConstructor | null = null;

/** A WebSocket class that adds the HTTP(S) proxy from the environment to the init of every connection. */
function createEnvProxyWebSocket(Base: WebSocketConstructor, env: ProviderEnv | undefined): WebSocketConstructor {
	return class extends Base {
		constructor(url: string, init?: string | string[] | WebSocketInit) {
			const initObject: WebSocketInit =
				typeof init === "string" || Array.isArray(init) ? { protocols: init } : { ...init };
			const proxyUrl = resolveHttpProxyUrlForTarget(url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"), env);
			// Bun's `proxy` option takes an HTTP(S) URL only, so a SOCKS proxy connects directly.
			super(url, {
				...initObject,
				...(proxyUrl && !proxyUrl.protocol.startsWith("socks") ? { proxy: proxyUrl.toString() } : {}),
			});
		}
	};
}

async function getWebSocketConstructor(env?: ProviderEnv): Promise<WebSocketConstructor | null> {
	if (!env && _cachedWebsocket) return _cachedWebsocket;

	const ctor = (globalThis as { WebSocket?: unknown }).WebSocket;
	if (typeof ctor !== "function") return null;
	const Base = ctor as unknown as WebSocketConstructor;

	// Bun does not apply HTTP proxy env vars to WebSocket connections: https://github.com/oven-sh/bun/issues/15489
	// TODO(marcio, oven-sh/bun#15489, 2027-03-01): drop this subclass once Bun applies the proxy env vars itself.
	if (typeof process !== "undefined" && process.versions?.bun) {
		const WebSocketWithProxy = createEnvProxyWebSocket(Base, env);
		if (!env) {
			_cachedWebsocket = WebSocketWithProxy;
		}
		return WebSocketWithProxy;
	}

	return Base;
}

function getWebSocketReadyState(socket: WebSocketLike): number | undefined {
	const readyState = (socket as { readyState?: unknown }).readyState;
	return typeof readyState === "number" ? readyState : undefined;
}

export function isWebSocketReusable(socket: WebSocketLike): boolean {
	const readyState = getWebSocketReadyState(socket);
	// If readyState is unavailable, assume the runtime keeps it open/reusable.
	return readyState === undefined || readyState === 1;
}

export function closeWebSocketSilently(socket: WebSocketLike, code = 1000, reason = "done"): void {
	try {
		socket.close(code, reason);
	} catch {
		// Closing a socket that already closed or never opened throws in some runtimes; the caller is done with it.
	}
}

interface ConnectWebSocketResult {
	readonly socket: WebSocketLike;
	readonly handshakeHeaders?: Record<string, string> | undefined;
}

export async function connectWebSocket(
	url: string,
	headers: Headers,
	signal?: AbortSignal,
	connectTimeoutMs = DEFAULT_WEBSOCKET_CONNECT_TIMEOUT_MS,
	env?: ProviderEnv,
	dispatcher?: unknown,
): Promise<ConnectWebSocketResult> {
	const WebSocketCtor = await getWebSocketConstructor(env);
	if (!WebSocketCtor) {
		throw new Error("WebSocket transport is not available in this runtime");
	}

	const wsHeaders = headersToRecord(headers);

	const proxyTargetUrl = url.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
	let proxyString: string | undefined;
	if (dispatcher === undefined) {
		try {
			const proxyUrl = resolveHttpProxyUrlForTarget(proxyTargetUrl, env);
			// The WebSocket `proxy` option takes an HTTP(S) proxy URL only; a SOCKS URL connects directly, as it
			// did when the resolver still rejected SOCKS.
			if (!proxyUrl?.protocol.startsWith("socks")) proxyString = proxyUrl?.toString();
		} catch {
			// A proxy URL the resolver rejects (malformed, SOCKS4, PAC) is ignored and the socket connects without a proxy:
			// the resolver's message quotes the proxy URL, which may carry credentials, so it is not surfaced.
			proxyString = undefined;
		}
	}

	const wsInit: WebSocketInit = {
		headers: wsHeaders,
		...(dispatcher !== undefined ? { dispatcher } : {}),
		...(proxyString !== undefined ? { proxy: proxyString } : {}),
	};

	return new Promise<ConnectWebSocketResult>((resolve, reject) => {
		let settled = false;
		let timeout: ReturnType<typeof setTimeout> | undefined;
		let socket: WebSocketLike;

		try {
			socket = new WebSocketCtor(url, wsInit);
		} catch (error) {
			reject(error instanceof Error ? error : new Error(String(error)));
			return;
		}

		const cleanup = () => {
			if (timeout) {
				clearTimeout(timeout);
				timeout = undefined;
			}
			socket.removeEventListener("open", onOpen);
			socket.removeEventListener("error", onError);
			socket.removeEventListener("close", onClose);
			signal?.removeEventListener("abort", onAbort);
		};
		const fail = (error: Error, closeReason?: string) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (closeReason) {
				closeWebSocketSilently(socket, 1000, closeReason);
			}
			reject(error);
		};
		const onOpen: WebSocketListener = (event) => {
			if (settled) return;
			settled = true;
			cleanup();
			const eventHeaders =
				event && typeof event === "object"
					? toHeadersInstance(
							"headers" in event
								? event.headers
								: "response" in event &&
										event.response &&
										typeof event.response === "object" &&
										"headers" in event.response
									? event.response.headers
									: undefined,
						)
					: undefined;
			resolve({
				socket,
				handshakeHeaders: eventHeaders ? headersToRecord(eventHeaders) : undefined,
			});
		};
		const onError: WebSocketListener = (event) => {
			fail(extractWebSocketError(event));
		};
		const onClose: WebSocketListener = (event) => {
			fail(extractWebSocketCloseError(event));
		};
		const onAbort = () => {
			fail(new Error("Request was aborted"), "aborted");
		};

		socket.addEventListener("open", onOpen);
		socket.addEventListener("error", onError);
		socket.addEventListener("close", onClose);
		signal?.addEventListener("abort", onAbort);

		if (connectTimeoutMs > 0) {
			timeout = setTimeout(() => {
				fail(new Error(`WebSocket connect timeout after ${connectTimeoutMs}ms`), "connect_timeout");
			}, connectTimeoutMs);
		}
		if (signal?.aborted) {
			onAbort();
		}
	});
}
