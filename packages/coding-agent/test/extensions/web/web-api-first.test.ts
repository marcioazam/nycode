// Audit finding 18: REST web_search backends and markdown/llms.txt negotiation in web_fetch, all
// through the pinned transport (offline: DNS and the transport are mocked).
import { lookup } from "node:dns/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ToolDefinition } from "../../../src/core/extensions/types.ts";
import { httpFetch } from "../../../src/extensions/_shared/web/web-transport.ts";
import webExtension from "../../../src/extensions/web/index.ts";
import { configuredSearchBackend, markdownAlternate } from "../../../src/extensions/web/search-backends.ts";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
vi.mock("../../../src/extensions/_shared/web/web-transport.ts", () => ({ httpFetch: vi.fn() }));

const fetchMock = vi.mocked(httpFetch);
const SETTINGS = { tools: { timeouts: {} } };

function load(): Map<string, ToolDefinition> {
	const tools = new Map<string, ToolDefinition>();
	webExtension({
		registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
		getSettings: () => SETTINGS,
		on: () => {},
	} as unknown as ExtensionAPI);
	return tools;
}

async function run(tool: ToolDefinition | undefined, params: unknown): Promise<string> {
	const result = await tool?.execute("id", params as never, undefined, undefined, {} as never);
	const block = result?.content[0];
	return block?.type === "text" ? block.text : "";
}

const respond = (body: string, contentType: string) =>
	new Response(body, { status: 200, headers: { "content-type": contentType } });

beforeEach(() => {
	fetchMock.mockReset();
	vi.mocked(lookup).mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
});
afterEach(() => vi.unstubAllEnvs());

describe("web_search REST backends", () => {
	it("is off without NYCODE_KEEP_WEB_SEARCH or a configured backend", () => {
		expect(load().has("web_search")).toBe(false);
		vi.stubEnv("NYCODE_WEB_SEARCH_BACKEND", "brave");
		expect(load().has("web_search")).toBe(false); // no key
	});

	it("queries Brave with the subscription header and prints its results", async () => {
		vi.stubEnv("NYCODE_WEB_SEARCH_BACKEND", "brave");
		vi.stubEnv("BRAVE_API_KEY", "k-brave");
		fetchMock.mockResolvedValueOnce(
			respond(
				JSON.stringify({
					web: { results: [{ title: "Node", url: "https://nodejs.org", description: "JS runtime" }] },
				}),
				"application/json",
			),
		);
		const text = await run(load().get("web_search"), { query: "node js" });
		expect(text).toBe("1. Node\n   https://nodejs.org\n   JS runtime");
		const [url, opts] = fetchMock.mock.calls[0];
		expect(url.href).toContain("api.search.brave.com");
		expect(opts.headers?.["X-Subscription-Token"]).toBe("k-brave");
	});

	it("posts to Tavily with a bearer key and JSON body", async () => {
		vi.stubEnv("NYCODE_WEB_SEARCH_BACKEND", "tavily");
		vi.stubEnv("TAVILY_API_KEY", "k-tav");
		fetchMock.mockResolvedValueOnce(
			respond(JSON.stringify({ results: [{ title: "A", url: "https://a.dev", content: "x" }] }), "application/json"),
		);
		await run(load().get("web_search"), { query: "q", count: 3 });
		const opts = fetchMock.mock.calls[0][1];
		expect(opts.method).toBe("POST");
		expect(opts.headers?.Authorization).toBe("Bearer k-tav");
		expect(JSON.parse(opts.body ?? "{}")).toEqual({ query: "q", max_results: 10 });
	});

	it("never reaches a backend that resolves to a private address", async () => {
		vi.stubEnv("NYCODE_WEB_SEARCH_BACKEND", "searxng");
		vi.stubEnv("NYCODE_SEARXNG_URL", "https://search.internal");
		vi.mocked(lookup).mockResolvedValue([{ address: "10.0.0.5", family: 4 }] as never);
		await expect(run(load().get("web_search"), { query: "q" })).rejects.toThrow();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("parses each backend's wire shape and skips malformed rows", () => {
		const exa = configuredSearchBackend({ NYCODE_WEB_SEARCH_BACKEND: "exa", EXA_API_KEY: "k" });
		expect(exa?.parse({ results: [{ title: "T", url: "https://t", text: "s" }, null, 7] })).toEqual([
			{ title: "T", url: "https://t", snippet: "s" },
		]);
		expect(configuredSearchBackend({ NYCODE_WEB_SEARCH_BACKEND: "nope" })).toBeUndefined();
	});
});

describe("web_fetch content negotiation (NYCODE_WEB_ALTERNATE=1)", () => {
	const page = (head: string, body: string) => `<html><head>${head}</head><body>${body}</body></html>`;

	it("reads the markdown alternate a page links", async () => {
		vi.stubEnv("NYCODE_WEB_ALTERNATE", "1");
		fetchMock
			.mockResolvedValueOnce(
				respond(page('<link rel="alternate" type="text/markdown" href="/doc.md">', "<p>html</p>"), "text/html"),
			)
			.mockResolvedValueOnce(respond("# Doc in markdown", "text/markdown"));
		expect(await run(load().get("web_fetch"), { url: "https://docs.example/doc" })).toBe("# Doc in markdown");
		expect(fetchMock.mock.calls[1][0].href).toBe("https://docs.example/doc.md");
	});

	it("falls back to /llms.txt for an empty client-rendered page", async () => {
		vi.stubEnv("NYCODE_WEB_ALTERNATE", "1");
		fetchMock
			.mockResolvedValueOnce(respond(page("", '<div id="root"></div>'), "text/html"))
			.mockResolvedValueOnce(respond("# Site\n- [Guide](https://spa.example/guide)", "text/plain"));
		expect(await run(load().get("web_fetch"), { url: "https://spa.example/app" })).toContain("# Site");
		expect(fetchMock.mock.calls[1][0].href).toBe("https://spa.example/llms.txt");
	});

	it("keeps the converted page when the extra fetch fails, and does nothing when off", async () => {
		vi.stubEnv("NYCODE_WEB_ALTERNATE", "1");
		fetchMock
			.mockResolvedValueOnce(respond(page("", "<p>short</p>"), "text/html"))
			.mockRejectedValueOnce(new Error("boom"));
		expect(await run(load().get("web_fetch"), { url: "https://x.example/a" })).toContain("short");
		vi.unstubAllEnvs();
		fetchMock.mockReset();
		fetchMock.mockResolvedValueOnce(
			respond(page('<link rel="alternate" type="text/markdown" href="/b.md">', "<p>page</p>"), "text/html"),
		);
		expect(await run(load().get("web_fetch"), { url: "https://y.example/b" })).toContain("page");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("finds alternates in any attribute order and ignores other link types", () => {
		expect(markdownAlternate('<link href="x.md" type="text/markdown" rel="alternate">', "https://a.b/c/")).toBe(
			"https://a.b/c/x.md",
		);
		expect(markdownAlternate('<link rel="alternate" type="application/rss+xml" href="/f">', "https://a.b")).toBe(
			undefined,
		);
	});
});
