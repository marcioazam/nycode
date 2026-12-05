import { describe, expect, it } from "vitest";
import { createMcpResultSchema } from "../../src/index.ts";

describe("createMcpResultSchema", () => {
	it("declares the CallToolResult, with any structured content without an output schema", () => {
		const schema = createMcpResultSchema(undefined) as {
			properties: Record<string, unknown>;
			required: string[];
			additionalProperties: boolean;
		};
		expect(Object.keys(schema.properties)).toEqual(["content", "structuredContent", "isError"]);
		expect(schema.properties.structuredContent).toEqual({});
		expect(schema.required).toEqual(["content"]);
		expect(schema.additionalProperties).toBe(true);
	});

	it("moves the output schema's local references below structuredContent, keeping data and remote references", () => {
		const hit = { type: "object", properties: { id: { type: "string" } } };
		const schema = createMcpResultSchema({
			type: "object",
			properties: {
				hits: { type: "array", items: { $ref: "#/$defs/Hit" } },
				children: { type: "array", items: { $ref: "#" } },
				// A property named like a keyword: its value is a schema.
				default: { $ref: "#/definitions/Hit" },
				remote: { $ref: "https://example.com/schema.json" },
			},
			$defs: { Hit: { ...hit, default: { $ref: "#/stays" } } },
			definitions: { Hit: hit },
		}) as {
			properties: {
				structuredContent: {
					properties: Record<"hits" | "children" | "default" | "remote", unknown>;
					$defs: { Hit: Record<string, unknown> };
				};
			};
		};
		const moved = schema.properties.structuredContent;
		const at = "#/properties/structuredContent";
		expect(moved.properties.hits).toEqual({ type: "array", items: { $ref: `${at}/$defs/Hit` } });
		expect(moved.properties.children).toEqual({ type: "array", items: { $ref: at } });
		expect(moved.properties.default).toEqual({ $ref: `${at}/definitions/Hit` });
		expect(moved.properties.remote).toEqual({ $ref: "https://example.com/schema.json" });
		expect(moved.$defs.Hit.default).toEqual({ $ref: "#/stays" });
	});
});

describe("createMcpResultSchema with a `__proto__` key", () => {
	it("keeps the key as an own property of a plain object", () => {
		const schema = createMcpResultSchema(JSON.parse('{"type":"object","__proto__":{"type":"string"}}')) as {
			properties: { structuredContent: Record<string, unknown> };
		};
		const moved = schema.properties.structuredContent;
		expect(Object.getPrototypeOf(moved)).toBe(Object.prototype);
		expect(Object.hasOwn(moved, "__proto__")).toBe(true);
	});
});
