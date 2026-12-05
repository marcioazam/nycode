import { describe, expect, it } from "vitest";
import {
	isValidMcpToolNameLength,
	limitMcpContent,
	MAX_MCP_TOOL_NAME_LENGTH,
	MCP_OUTPUT_HARD_MAX_CHARS,
	normalizeMcpInputSchema,
} from "../../src/index.ts";

describe("MCP input schema flattening, name length limit, and output limit override", () => {
	it("flattens root anyOf/oneOf keeping only common required keys", () => {
		const normalized = normalizeMcpInputSchema({
			oneOf: [
				{
					type: "object",
					description: "By ID",
					properties: { id: { type: "string" }, tenant: { type: "string" } },
					required: ["id", "tenant"],
				},
				{
					type: "object",
					description: "By slug",
					properties: { slug: { type: "string" }, tenant: { type: "string" } },
					required: ["slug", "tenant"],
				},
			],
		});
		expect(normalized.type).toBe("object");
		expect(normalized.oneOf).toBeUndefined();
		expect(Object.keys(normalized.properties as Record<string, unknown>).sort()).toEqual(["id", "slug", "tenant"]);
		expect(normalized.required).toEqual(["tenant"]);
		expect(normalized.description).toContain("By ID");
		expect(normalized.description).toContain("By slug");
	});

	it("flattens root allOf unioning properties and required keys", () => {
		const normalized = normalizeMcpInputSchema({
			allOf: [
				{ type: "object", properties: { a: { type: "string" } }, required: ["a"] },
				{ type: "object", properties: { b: { type: "number" } }, required: ["b"] },
			],
		});
		expect(normalized.type).toBe("object");
		expect(normalized.allOf).toBeUndefined();
		expect(Object.keys(normalized.properties as Record<string, unknown>).sort()).toEqual(["a", "b"]);
		expect((normalized.required as string[]).sort()).toEqual(["a", "b"]);
	});

	it("falls back cleanly to parameterless object schema when root is non-object", () => {
		expect(normalizeMcpInputSchema({ type: "string", description: "raw" })).toEqual({
			type: "object",
			properties: {},
			description: "raw",
		});
		expect(normalizeMcpInputSchema({ anyOf: [{ type: "string" }, { type: "number" }] })).toEqual({
			type: "object",
			properties: {},
		});
	});

	it("enforces MAX_MCP_TOOL_NAME_LENGTH = 128 and clamps limitMcpContent override at 500k", async () => {
		expect(MAX_MCP_TOOL_NAME_LENGTH).toBe(128);
		expect(isValidMcpToolNameLength("a".repeat(128))).toBe(true);
		expect(isValidMcpToolNameLength("a".repeat(129))).toBe(false);
		expect(isValidMcpToolNameLength("")).toBe(false);

		const text50k = "x".repeat(50_000);
		const defaultRes = await limitMcpContent([{ type: "text", text: text50k }]);
		expect((defaultRes.content[0] as { text: string }).text).toContain("truncated");

		const allowedRes = await limitMcpContent([{ type: "text", text: text50k }], undefined, 100_000);
		expect((allowedRes.content[0] as { text: string }).text).toBe(text50k);

		const huge = "y".repeat(MCP_OUTPUT_HARD_MAX_CHARS + 10_000);
		const clampedRes = await limitMcpContent([{ type: "text", text: huge }], undefined, 999_999);
		expect((clampedRes.content[0] as { text: string }).text).toContain("truncated");
	});
});
