import { describe, expect, it } from "vitest";
import { ByteLruCache, DEFAULT_BYTE_LRU_MAX_BYTES } from "../../../src/core/web/byte-lru-cache.ts";

describe("ByteLruCache", () => {
	it("defaults to 16 MiB and evicts least-recently-used items when full", () => {
		const def = new ByteLruCache<string, string>();
		expect(def.maxBytes).toBe(16 * 1024 * 1024);
		expect(DEFAULT_BYTE_LRU_MAX_BYTES).toBe(16 * 1024 * 1024);

		const cache = new ByteLruCache<string, string>(100);
		expect(cache.set("a", "a".repeat(40))).toBe(true);
		expect(cache.set("b", "b".repeat(40))).toBe(true);
		expect(cache.bytes).toBe(80);

		// Touch "a" so "b" becomes least recently used.
		expect(cache.get("a")).toBe("a".repeat(40));
		expect(cache.set("c", "c".repeat(40))).toBe(true);

		expect(cache.has("b")).toBe(false);
		expect(cache.has("a")).toBe(true);
		expect(cache.has("c")).toBe(true);
		expect(cache.bytes).toBe(80);
	});

	it("refuses individual items larger than maxBytes without corrupting totalBytes", () => {
		const cache = new ByteLruCache<string, string>(64);
		expect(cache.set("ok", "x".repeat(32))).toBe(true);
		expect(cache.set("huge", "y".repeat(65))).toBe(false);
		expect(cache.has("huge")).toBe(false);
		expect(cache.has("ok")).toBe(true);
		expect(cache.bytes).toBe(32);

		// Replacing an existing key with an oversized item removes the old key.
		expect(cache.set("ok", "z".repeat(100))).toBe(false);
		expect(cache.has("ok")).toBe(false);
		expect(cache.bytes).toBe(0);
	});

	it("supports custom sizeOf, delete, peek, iteration, and clear", () => {
		const cache = new ByteLruCache<string, { body: string }>(20, (v) => v.body.length);
		cache.set("k1", { body: "1234567890" });
		cache.set("k2", { body: "abcdefghij" });
		expect(cache.peek("k1")?.body).toBe("1234567890"); // does not promote k1
		cache.set("k3", { body: "zzzzzzzzzz" }); // evicts k1
		expect(cache.has("k1")).toBe(false);
		expect([...cache.keys()]).toEqual(["k2", "k3"]);
		expect(cache.delete("k2")).toBe(true);
		expect(cache.bytes).toBe(10);
		cache.clear();
		expect(cache.size).toBe(0);
		expect(cache.bytes).toBe(0);
	});
});
