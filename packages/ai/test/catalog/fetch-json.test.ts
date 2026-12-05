import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJson } from "../../catalog/sources/fetch-json.ts";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("catalog fetchJson", () => {
	it("returns the parsed body of an ok response", async () => {
		vi.stubGlobal("fetch", async () => Response.json({ data: [1, 2] }));
		expect(await fetchJson<{ data: number[] }>("https://example.test/models", "Example API")).toEqual({
			data: [1, 2],
		});
	});

	it("names the source and the status of a failed response", async () => {
		vi.stubGlobal("fetch", async () => new Response("nope", { status: 503 }));
		await expect(fetchJson("https://example.test/models", "Example API")).rejects.toThrow("Example API returned 503");
	});

	// A stalled upstream used to hang `npm run build` (generate-models) for ever.
	it("gives up on a request that never completes", async () => {
		vi.stubGlobal(
			"fetch",
			(_url: string, init: RequestInit) =>
				new Promise((_resolve, reject) => {
					init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
				}),
		);
		await expect(fetchJson("https://example.test/models", "Example API", 20)).rejects.toThrow(
			"Example API timed out after 20 ms",
		);
	});

	it("passes other failures through unchanged", async () => {
		vi.stubGlobal("fetch", async () => {
			throw new TypeError("fetch failed");
		});
		await expect(fetchJson("https://example.test/models", "Example API")).rejects.toThrow("fetch failed");
	});
});
