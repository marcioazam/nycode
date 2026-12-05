/**
 * Web transport
 *
 * A single HTTP(S) request pinned to a caller-supplied DNS resolution. Global `fetch`
 * resolves the hostname itself, independently of any prior guard, so a validate-then-fetch
 * SSRF check has a time-of-check/time-of-use gap: a zero-TTL record can answer public to
 * the guard and private to fetch's own lookup. `node:http`/`node:https` accept a `lookup`
 * option, which is the seam that closes the gap: the socket connects to exactly the address
 * the guard validated, while `servername` (SNI, certificate validation) and the `Host`
 * header stay the real hostname, so virtual hosts and TLS still work.
 */

import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";

export interface TransportOptions {
	signal: AbortSignal;
	lookup?: LookupFunction;
	userAgent: string;
	method?: "GET" | "POST";
	headers?: Record<string, string>;
	body?: string;
	/** Caller-acknowledged opt-in for an admin-configured private endpoint (e.g. local SearXNG). */
	allowPrivateEndpoint?: boolean;
	/** Caller-acknowledged opt-in to keep an explicit http: URL without upgrading to https:. */
	skipHttpsUpgrade?: boolean;
}

/** What a REST call adds to the plain GET (OhMyPi audit finding 18), spread into TransportOptions. */
export interface HttpRequestInit {
	method: "GET" | "POST";
	headers?: Record<string, string>;
	body?: string;
}

/** Statuses the WHATWG Response constructor forbids a body on (per the fetch spec). */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/** Node's incoming headers as fetch Headers; a repeated header is comma-joined. */
function toHeaders(incoming: IncomingHttpHeaders): Headers {
	const headers = new Headers();
	for (const [key, value] of Object.entries(incoming)) {
		if (typeof value === "string") headers.set(key, value);
		else if (Array.isArray(value)) headers.set(key, value.join(", "));
	}
	return headers;
}

function hasHeader(headers: Record<string, string>, lowerName: string): boolean {
	return Object.keys(headers).some((key) => key.toLowerCase() === lowerName);
}

/** One request, no redirect following (the caller re-validates and re-pins per hop). */
export function httpFetch(url: URL, opts: TransportOptions): Promise<Response> {
	const request = url.protocol === "https:" ? httpsRequest : httpRequest;
	const method = opts.method ?? "GET";
	const headers: Record<string, string> = { ...opts.headers };
	if (!hasHeader(headers, "user-agent")) headers["User-Agent"] = opts.userAgent;
	if (!hasHeader(headers, "accept")) {
		// Prefer markdown, as Claude's WebFetch does, so a content-negotiating
		// server can return markdown directly and skip the lossy HTML conversion.
		headers.Accept = "text/markdown, text/html;q=0.9, */*;q=0.8";
	}
	const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : undefined;
	if (bodyBuf !== undefined && !hasHeader(headers, "content-length")) {
		headers["Content-Length"] = String(bodyBuf.byteLength);
	}
	return new Promise((resolve, reject) => {
		const req = request(
			url,
			{
				method,
				headers,
				signal: opts.signal,
				...(opts.lookup ? { lookup: opts.lookup } : {}),
				// servername is left to default to url.hostname, so SNI and certificate
				// validation use the real host even though the socket connects to the pinned IP.
			},
			(res) => {
				try {
					const responseHeaders = toHeaders(res.headers);
					const status = res.statusCode ?? 0;
					// The Response constructor throws for a non-null body on a null-body status
					// (204/205/304) and a RangeError for a status outside 200-599, which node's
					// parser passes through for any three digits (600, 999). That throw fires here,
					// off the Promise executor, so without this guard it escapes as an
					// uncaughtException and Nycode exits. Null-body statuses get a null body; anything
					// else that throws rejects.
					let body: ReadableStream<Uint8Array> | null;
					if (NULL_BODY_STATUSES.has(status)) {
						res.resume(); // drain so the underlying socket can be reused or closed
						body = null;
					} else {
						body = Readable.toWeb(res) as ReadableStream<Uint8Array>;
					}
					resolve(new Response(body, { status, headers: responseHeaders }));
				} catch (err) {
					res.resume(); // drain so the socket can close
					reject(err);
				}
			},
		);
		req.on("error", reject);
		if (bodyBuf !== undefined) req.end(bodyBuf);
		else req.end();
	});
}
