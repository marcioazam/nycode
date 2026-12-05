/**
 * Structured web search provider adapters (Tavily, Brave, Exa, SearXNG) + DuckDuckGo HTML fallback.
 *
 * Uses the shared SSRF-pinned web transport. Private endpoints and plain HTTP are permitted ONLY
 * for an admin-configured SEARXNG_URL origin — never for model-supplied URLs or cross-origin hops.
 */

import type { LookupFunction } from "node:net";
import { isOfflineModeEnabled } from "../../management-http/offline-mode.ts";
import { parseNumericEnv } from "../_shared/util/values.ts";
import { removeTags } from "../_shared/web/html-markdown.ts";
import { httpFetch, type TransportOptions } from "../_shared/web/web-transport.ts";

export type SearchProviderName = "tavily" | "brave" | "exa" | "searxng" | "duckduckgo";

export interface WebSearchSettings {
	provider?: SearchProviderName;
	apiKeyEnv?: string;
	endpoint?: string;
	maxSearchesPerSession?: number;
}

export interface ResolvedSearchProvider {
	name: SearchProviderName;
	apiKey?: string;
	endpoint?: string;
}

export interface SearchResult {
	title: string;
	url: string;
	snippet: string;
}

export interface WebSearchParams {
	query: string;
	count?: number;
	allowed_domains?: string[];
	blocked_domains?: string[];
}

export type SearchTransport = (url: URL, opts: TransportOptions) => Promise<Response>;

export interface WebSearchExecuteOptions {
	signal?: AbortSignal;
	userAgent: string;
	timeoutMs: number;
	maxBytes?: number;
	transport?: SearchTransport;
	resolvePublicLookup: (url: URL) => Promise<LookupFunction>;
}

const DEFAULT_MAX_SEARCHES_PER_SESSION = 200;
const DEFAULT_SEARCH_MAX_BYTES = 512_000;
const DUCKDUCKGO_ENDPOINT = "https://html.duckduckgo.com/html/?q=";
const TAVILY_ENDPOINT = "https://api.tavily.com/search";
const BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const EXA_ENDPOINT = "https://api.exa.ai/search";

const ENTITIES: Record<string, string> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#x27;": "'",
	"&#39;": "'",
	"&nbsp;": " ",
};

export function decodeEntities(text: string): string {
	return text.replace(/&(?:amp|lt|gt|quot|#x27|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);
}

export function stripTags(html: string): string {
	return decodeEntities(removeTags(html)).replace(/\s+/g, " ").trim();
}

/** Resolve DuckDuckGo's redirect links (/l/?uddg=<encoded>) to the target URL. */
export function resolveResultUrl(href: string): string {
	const match = /[?&]uddg=([^&]+)/.exec(href);
	if (match) {
		try {
			return decodeURIComponent(match[1]);
		} catch {
			return href;
		}
	}
	return href.startsWith("//") ? `https:${href}` : href;
}

/** Keep results whose host matches an allowed domain (or is not blocked). A domain
 * matches the host itself or any subdomain of it, as Claude's domain scoping does. */
export function filterByDomain(
	results: SearchResult[],
	allowed: string[] | undefined,
	blocked: string[] | undefined,
): SearchResult[] {
	const hostOf = (url: string): string => {
		try {
			return new URL(url).hostname.toLowerCase();
		} catch {
			return "";
		}
	};
	const matches = (host: string, domain: string): boolean => {
		const d = domain.toLowerCase().replace(/^\.+/, "");
		return host === d || host.endsWith(`.${d}`);
	};
	let out = results;
	if (allowed && allowed.length > 0) out = out.filter((r) => allowed.some((d) => matches(hostOf(r.url), d)));
	else if (blocked && blocked.length > 0) out = out.filter((r) => !blocked.some((d) => matches(hostOf(r.url), d)));
	return out;
}

export function parseSearchResults(html: string, limit: number): SearchResult[] {
	const results: SearchResult[] = [];
	const anchorPattern = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
	const snippetPattern = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/;
	const anchors = [...html.matchAll(anchorPattern)];
	for (let i = 0; i < anchors.length && results.length < limit; i++) {
		const match = anchors[i];
		const url = resolveResultUrl(match[1]);
		const title = stripTags(match[2]);
		if (!title || url.includes("duckduckgo.com/y.js")) continue;
		const block = html.slice((match.index ?? 0) + match[0].length, anchors[i + 1]?.index ?? html.length);
		const snippet = snippetPattern.exec(block);
		results.push({ title, url, snippet: snippet ? stripTags(snippet[1]) : "" });
	}
	return results;
}

function validHttpUrl(raw: string | undefined): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

/** Resolve the configured web search provider, or undefined when web_search should stay unregistered. */
export function resolveSearchProvider(
	settings?: WebSearchSettings,
	env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedSearchProvider | undefined {
	if (isOfflineModeEnabled(env)) return undefined;

	const envKey = (defaultVar: string): string | undefined => {
		const name = settings?.apiKeyEnv?.trim() || defaultVar;
		return env[name]?.trim() || undefined;
	};

	const explicit = settings?.provider;
	if (explicit === "tavily") {
		const apiKey = envKey("TAVILY_API_KEY");
		return apiKey ? { name: "tavily", apiKey, endpoint: validHttpUrl(settings?.endpoint) } : undefined;
	}
	if (explicit === "brave") {
		const apiKey = envKey("BRAVE_SEARCH_API_KEY");
		return apiKey ? { name: "brave", apiKey, endpoint: validHttpUrl(settings?.endpoint) } : undefined;
	}
	if (explicit === "exa") {
		const apiKey = envKey("EXA_API_KEY");
		return apiKey ? { name: "exa", apiKey, endpoint: validHttpUrl(settings?.endpoint) } : undefined;
	}
	if (explicit === "searxng") {
		const endpoint = validHttpUrl(settings?.endpoint) ?? validHttpUrl(env.SEARXNG_URL);
		return endpoint ? { name: "searxng", endpoint } : undefined;
	}
	if (explicit === "duckduckgo") {
		return { name: "duckduckgo" };
	}

	const tavilyKey = env.TAVILY_API_KEY?.trim();
	if (tavilyKey) return { name: "tavily", apiKey: tavilyKey, endpoint: validHttpUrl(settings?.endpoint) };

	const braveKey = env.BRAVE_SEARCH_API_KEY?.trim();
	if (braveKey) return { name: "brave", apiKey: braveKey, endpoint: validHttpUrl(settings?.endpoint) };

	const exaKey = env.EXA_API_KEY?.trim();
	if (exaKey) return { name: "exa", apiKey: exaKey, endpoint: validHttpUrl(settings?.endpoint) };

	const searxngUrl = validHttpUrl(env.SEARXNG_URL);
	if (searxngUrl) return { name: "searxng", endpoint: searxngUrl };

	if (env.NYCODE_KEEP_WEB_SEARCH === "1") return { name: "duckduckgo" };
	return undefined;
}

/** Session search cap from CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION, then settings, then 200. */
export function maxSearchesPerSession(
	settings?: WebSearchSettings,
	env: Readonly<Record<string, string | undefined>> = process.env,
): number {
	const fromEnv = parseNumericEnv(env.CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION);
	if (fromEnv !== undefined && Number.isSafeInteger(fromEnv) && fromEnv >= 0) return fromEnv;
	const fromSettings = settings?.maxSearchesPerSession;
	if (typeof fromSettings === "number" && Number.isSafeInteger(fromSettings) && fromSettings >= 0) return fromSettings;
	return DEFAULT_MAX_SEARCHES_PER_SESSION;
}

function redactSecret(message: string, secret: string | undefined): string {
	if (!secret) return message;
	return message.split(secret).join("[REDACTED]");
}

function combinedSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
	const timeout = AbortSignal.timeout(timeoutMs);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
	const bytes = new Uint8Array(await response.arrayBuffer());
	return new TextDecoder().decode(bytes.subarray(0, maxBytes));
}

async function requestSearch(
	url: URL,
	opts: {
		method: "GET" | "POST";
		headers: Record<string, string>;
		body?: string;
		allowPrivateOrigin?: string;
	},
	exec: WebSearchExecuteOptions,
): Promise<string> {
	const transport = exec.transport ?? httpFetch;
	const allowPrivate = opts.allowPrivateOrigin !== undefined && url.origin === opts.allowPrivateOrigin;
	const lookup = allowPrivate ? undefined : await exec.resolvePublicLookup(url);
	const response = await transport(url, {
		method: opts.method,
		headers: opts.headers,
		body: opts.body,
		signal: combinedSignal(exec.signal, exec.timeoutMs),
		lookup,
		userAgent: exec.userAgent,
		allowPrivateEndpoint: allowPrivate,
		skipHttpsUpgrade: allowPrivate,
	});
	if (!response.ok) {
		void response.body?.cancel().catch(() => {});
		throw new Error(`HTTP ${response.status} from search provider (${url.hostname})`);
	}
	return readBoundedText(response, exec.maxBytes ?? DEFAULT_SEARCH_MAX_BYTES);
}

function normalizeJsonResults(items: unknown, pickSnippet: (item: Record<string, unknown>) => string): SearchResult[] {
	if (!Array.isArray(items)) return [];
	const out: SearchResult[] = [];
	for (const raw of items) {
		if (!raw || typeof raw !== "object") continue;
		const item = raw as Record<string, unknown>;
		const url = typeof item.url === "string" ? item.url.trim() : "";
		if (!url) continue;
		const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : url;
		const snippet = pickSnippet(item).replace(/\s+/g, " ").trim();
		out.push({ title, url, snippet });
	}
	return out;
}

function buildSearxngUrl(endpoint: string, query: string): URL {
	const url = new URL(endpoint);
	const pathname = url.pathname.replace(/\/+$/, "");
	url.pathname = pathname.endsWith("/search") ? pathname : `${pathname}/search`;
	url.searchParams.set("q", query);
	url.searchParams.set("format", "json");
	return url;
}

/** Run a search against the resolved provider, applying domain filtering and secret redaction. */
export async function executeWebSearch(
	params: WebSearchParams,
	provider: ResolvedSearchProvider,
	exec: WebSearchExecuteOptions,
): Promise<SearchResult[]> {
	const limit = Math.max(1, Math.min(params.count ?? 5, 10));
	const fetchCount =
		params.allowed_domains?.length || params.blocked_domains?.length ? Math.max(limit * 2, 10) : limit;
	try {
		let results: SearchResult[];
		if (provider.name === "tavily") {
			const url = new URL(provider.endpoint ?? TAVILY_ENDPOINT);
			const payload: Record<string, unknown> = { query: params.query, max_results: fetchCount };
			if (params.allowed_domains?.length) payload.include_domains = params.allowed_domains;
			if (params.blocked_domains?.length) payload.exclude_domains = params.blocked_domains;
			const raw = await requestSearch(
				url,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json",
						Authorization: `Bearer ${provider.apiKey ?? ""}`,
					},
					body: JSON.stringify(payload),
				},
				exec,
			);
			const data = JSON.parse(raw) as { results?: unknown };
			results = normalizeJsonResults(data.results, (item) =>
				typeof item.content === "string" ? item.content : typeof item.snippet === "string" ? item.snippet : "",
			);
		} else if (provider.name === "brave") {
			const url = new URL(provider.endpoint ?? BRAVE_ENDPOINT);
			url.searchParams.set("q", params.query);
			url.searchParams.set("count", String(fetchCount));
			const raw = await requestSearch(
				url,
				{
					method: "GET",
					headers: {
						Accept: "application/json",
						"X-Subscription-Token": provider.apiKey ?? "",
					},
				},
				exec,
			);
			const data = JSON.parse(raw) as { web?: { results?: unknown } };
			results = normalizeJsonResults(data.web?.results, (item) =>
				typeof item.description === "string" ? item.description : "",
			);
		} else if (provider.name === "exa") {
			const url = new URL(provider.endpoint ?? EXA_ENDPOINT);
			const payload: Record<string, unknown> = {
				query: params.query,
				numResults: fetchCount,
				contents: { text: { maxCharacters: 400 } },
			};
			if (params.allowed_domains?.length) payload.includeDomains = params.allowed_domains;
			if (params.blocked_domains?.length) payload.excludeDomains = params.blocked_domains;
			const raw = await requestSearch(
				url,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json",
						"x-api-key": provider.apiKey ?? "",
					},
					body: JSON.stringify(payload),
				},
				exec,
			);
			const data = JSON.parse(raw) as { results?: unknown };
			results = normalizeJsonResults(data.results, (item) => {
				if (Array.isArray(item.highlights)) {
					return item.highlights.filter((h): h is string => typeof h === "string").join(" ");
				}
				return typeof item.text === "string" ? item.text : "";
			});
		} else if (provider.name === "searxng") {
			if (!provider.endpoint) throw new Error("SearXNG search requires SEARXNG_URL or web.search.endpoint");
			const configuredOrigin = new URL(provider.endpoint).origin;
			const url = buildSearxngUrl(provider.endpoint, params.query);
			const raw = await requestSearch(
				url,
				{
					method: "GET",
					headers: { Accept: "application/json" },
					allowPrivateOrigin: configuredOrigin,
				},
				exec,
			);
			const data = JSON.parse(raw) as { results?: unknown };
			results = normalizeJsonResults(data.results, (item) => (typeof item.content === "string" ? item.content : ""));
		} else {
			const url = new URL(DUCKDUCKGO_ENDPOINT + encodeURIComponent(params.query));
			const html = await requestSearch(
				url,
				{
					method: "GET",
					headers: { Accept: "text/html, */*;q=0.8" },
				},
				exec,
			);
			results = parseSearchResults(html, Math.max(fetchCount, 10));
		}
		return filterByDomain(results, params.allowed_domains, params.blocked_domains).slice(0, limit);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(redactSecret(message, provider.apiKey));
	}
}
