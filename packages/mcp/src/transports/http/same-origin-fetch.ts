import type { McpFetch } from "./auth-provider.ts";
import { discardBody } from "./response-body.ts";

export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

export interface SameOriginFetchOptions {
	/** Maximum number of same-origin redirects to follow. Default: 5. */
	maxRedirects?: number | undefined;
	/** Allow cross-origin HTTP redirects when explicitly opted in. Default: false. */
	allowCrossOriginRedirects?: boolean | undefined;
}

/** Whether a WHATWG `URL.hostname` names this machine (IPv6 hostnames keep their brackets). */
export function isLoopbackHost(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

const defaultWrappedFetches = new WeakSet<McpFetch>();

/**
 * Performs an HTTP request with `redirect: "manual"`, following `301`/`302`/`303`/`307`/`308`
 * up to `maxRedirects` hops only when `nextUrl.origin === originalUrl.origin` (unless
 * `allowCrossOriginRedirects` is `true`) and never downgrading `https:` to non-loopback `http:`.
 */
export async function fetchSameOrigin(
	input: string | URL,
	init?: RequestInit,
	baseFetch: McpFetch = globalThis.fetch,
	options: SameOriginFetchOptions = {},
): Promise<Response> {
	const callFetch: McpFetch = (url, requestInit) => baseFetch(url, requestInit);
	const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
	const allowCrossOrigin = options.allowCrossOriginRedirects === true;
	const originalUrl = new URL(input);
	let currentUrl = originalUrl;
	let method = (init?.method ?? "GET").toUpperCase();
	let body = init?.body;
	const headers = new Headers(init?.headers);

	for (let hops = 0; ; hops++) {
		const response = await callFetch(currentUrl, {
			...init,
			method,
			headers,
			body: body ?? null,
			redirect: "manual",
		});
		if (!REDIRECT_STATUSES.has(response.status)) return response;
		const location = response.headers.get("location");
		if (!location) return response;
		await discardBody(response);

		if (hops >= maxRedirects) {
			throw new Error(`MCP HTTP redirect limit (${maxRedirects}) exceeded for ${originalUrl.href}`);
		}

		let nextUrl: URL;
		try {
			nextUrl = new URL(location, currentUrl);
		} catch {
			throw new Error(`Invalid MCP HTTP redirect Location "${location}" from ${currentUrl.href}`);
		}
		if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
			throw new Error(`Unsupported MCP HTTP redirect protocol "${nextUrl.protocol}" from ${currentUrl.href}`);
		}
		if (
			(originalUrl.protocol === "https:" || currentUrl.protocol === "https:") &&
			nextUrl.protocol === "http:" &&
			!isLoopbackHost(nextUrl.hostname)
		) {
			throw new Error(`Refusing insecure HTTP downgrade redirect from ${currentUrl.href} to ${nextUrl.href}`);
		}
		if (!allowCrossOrigin && nextUrl.origin !== originalUrl.origin) {
			throw new Error(`Refusing cross-origin MCP HTTP redirect from ${originalUrl.origin} to ${nextUrl.origin}`);
		}
		if (nextUrl.origin !== currentUrl.origin) {
			headers.delete("authorization");
			headers.delete("cookie");
		}
		if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
			method = "GET";
			body = undefined;
			headers.delete("content-type");
			headers.delete("content-length");
		}
		currentUrl = nextUrl;
	}
}

/** Wraps a `fetch` implementation with {@link fetchSameOrigin}, avoiding duplicate default wrappers. */
export function createSameOriginFetch(
	baseFetch: McpFetch = globalThis.fetch,
	options: SameOriginFetchOptions = {},
): McpFetch {
	const isDefaultOptions = options.maxRedirects === undefined && !options.allowCrossOriginRedirects;
	if (isDefaultOptions && defaultWrappedFetches.has(baseFetch)) return baseFetch;
	const wrapped: McpFetch = (input, init) => fetchSameOrigin(input, init, baseFetch, options);
	if (isDefaultOptions) defaultWrappedFetches.add(wrapped);
	return wrapped;
}
