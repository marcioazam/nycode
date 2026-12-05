import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactMcpInputSchema, DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES, normalizeMcpInputSchema } from "../../src/index.ts";

function byteLength(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}

describe("normalizeMcpInputSchema", () => {
	it("adds type object and empty properties when missing", () => {
		expect(normalizeMcpInputSchema({})).toEqual({ type: "object", properties: {} });
		expect(normalizeMcpInputSchema({ type: "object" })).toEqual({ type: "object", properties: {} });
	});

	it("keeps the schema's own keywords when within the byte cap", () => {
		const schema = {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
			additionalProperties: false,
		};
		expect(normalizeMcpInputSchema(schema)).toEqual(schema);
		expect(normalizeMcpInputSchema({ properties: { a: {} }, $defs: { x: {} } })).toEqual({
			type: "object",
			properties: { a: {} },
			$defs: { x: {} },
		});
	});
});

describe("compactMcpInputSchema", () => {
	it("Pass 1 (stripDescriptions): strips metadata keywords while preserving properties named like metadata", () => {
		const schema = {
			type: "object",
			title: "SearchTool",
			description: "doc ".repeat(1200),
			properties: {
				description: {
					type: "string",
					description: "field doc ".repeat(200),
					title: "DescriptionField",
					examples: ["one", "two"],
					$comment: "internal note",
					default: "fallback",
				},
				limit: { type: "integer", default: 10, description: "max items" },
			},
			required: ["description"],
		};
		expect(byteLength(schema)).toBeGreaterThan(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);

		const compacted = compactMcpInputSchema(schema);
		expect(byteLength(compacted)).toBeLessThanOrEqual(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);
		expect(compacted).toEqual({
			type: "object",
			properties: {
				description: { type: "string" },
				limit: { type: "integer" },
			},
			required: ["description"],
		});
	});

	it("Pass 2 (dropDefinitions): inlines tiny local $refs and replaces huge or unresolved $refs with {}", () => {
		const hugeDefProperties: Record<string, unknown> = {};
		for (let i = 0; i < 120; i++) {
			hugeDefProperties[`field_${i}`] = { type: "string", pattern: `^[a-z0-9_]{${i + 1},64}$` };
		}
		const schema = {
			type: "object",
			properties: {
				mode: { $ref: "#/$defs/TinyMode" },
				payload: { $ref: "#/$defs/HugePayload" },
				missing: { $ref: "#/$defs/DoesNotExist" },
			},
			required: ["mode", "payload"],
			$defs: {
				TinyMode: { type: "string", enum: ["fast", "full"] },
				HugePayload: { type: "object", properties: hugeDefProperties },
			},
		};
		expect(byteLength(schema)).toBeGreaterThan(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);

		const compacted = compactMcpInputSchema(schema);
		expect(byteLength(compacted)).toBeLessThanOrEqual(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);
		expect(compacted).toEqual({
			type: "object",
			properties: {
				mode: { type: "string", enum: ["fast", "full"] },
				payload: {},
				missing: {},
			},
			required: ["mode", "payload"],
		});
	});

	it("Pass 3 (collapseDeepObjects): collapses nested object properties and array items beyond depth 2", () => {
		const level3Properties: Record<string, unknown> = {};
		for (let i = 0; i < 150; i++) {
			level3Properties[`deep_${i}`] = { type: "string", minLength: i };
		}
		const schema = {
			type: "object",
			properties: {
				filter: {
					type: "object",
					properties: {
						keepShallow: { type: "string" },
						nestedConfig: {
							type: "object",
							properties: level3Properties,
						},
						nestedList: {
							type: "array",
							items: { type: "object", properties: level3Properties },
						},
					},
				},
			},
			required: ["filter"],
		};
		expect(byteLength(schema)).toBeGreaterThan(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);

		const compacted = compactMcpInputSchema(schema);
		expect(byteLength(compacted)).toBeLessThanOrEqual(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);
		expect(compacted).toEqual({
			type: "object",
			properties: {
				filter: {
					type: "object",
					properties: {
						keepShallow: { type: "string" },
						nestedConfig: { type: "object" },
						nestedList: { type: "array", items: {} },
					},
				},
			},
			required: ["filter"],
		});
	});

	it("Pass 4 (pruneCompositions + stubbing): compacts a >100 KB schema below 5 KB while keeping top-level properties and required", () => {
		const properties: Record<string, unknown> = {};
		const required: string[] = [];
		for (let i = 0; i < 60; i++) {
			const name = `param_${String(i).padStart(2, "0")}`;
			if (i < 5) required.push(name);
			properties[name] = {
				type: i % 2 === 0 ? "string" : "object",
				description: "verbose documentation ".repeat(30),
				anyOf: Array.from({ length: 12 }, (_, idx) => ({
					type: "string",
					enum: Array.from({ length: 15 }, (__, e) => `opt_${i}_${idx}_${e}`),
				})),
			};
		}
		const hugeSchema = {
			$schema: "https://json-schema.org/draft/2020-12/schema",
			type: "object",
			properties,
			required,
			allOf: [{ properties: { extra_rule: { type: "string" } } }],
		};
		expect(byteLength(hugeSchema)).toBeGreaterThan(100_000);

		const compacted = normalizeMcpInputSchema(hugeSchema);
		expect(byteLength(compacted)).toBeLessThanOrEqual(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);
		expect(compacted.type).toBe("object");
		// The root allOf branch is flattened into the root first (input-schema-flatten.test.ts), so its property stays.
		expect(Object.keys(compacted.properties as Record<string, unknown>)).toEqual([
			...Object.keys(properties),
			"extra_rule",
		]);
		expect(compacted.required).toEqual(required);
		// Deterministic across repeated invocations.
		expect(normalizeMcpInputSchema(hugeSchema)).toEqual(compacted);
		// Infinity disables compaction.
		expect(byteLength(normalizeMcpInputSchema(hugeSchema, { maxBytes: Number.POSITIVE_INFINITY }))).toBeGreaterThan(
			100_000,
		);
	});
});

describe("schema keys named like Object.prototype members", () => {
	// A server's schema is parsed JSON, where `__proto__` is an ordinary own key.
	const schema = JSON.parse(
		'{"type":"object","properties":{"__proto__":{"type":"string","description":"x"},"constructor":{"type":"number"}},"required":["__proto__"]}',
	) as Record<string, unknown>;

	it("keeps a `__proto__` property as an own key without changing the result's prototype", () => {
		for (const result of [
			normalizeMcpInputSchema(schema),
			compactMcpInputSchema(schema, 60),
			normalizeMcpInputSchema(schema, { maxBytes: 60 }),
		]) {
			const properties = result.properties as Record<string, unknown>;
			expect(Object.getPrototypeOf(properties)).toBe(Object.prototype);
			expect(Object.keys(properties)).toEqual(["__proto__", "constructor"]);
			expect(JSON.parse(JSON.stringify(result)).required).toEqual(["__proto__"]);
		}
	});

	it("does not take inherited names as flattened properties", () => {
		const flattened = normalizeMcpInputSchema({
			anyOf: [{ type: "object", properties: { a: { type: "string" } }, required: ["a", "constructor"] }],
		});
		expect(flattened.required).toEqual(["a"]);
	});
});

describe("normalizeMcpInputSchema top-level names (property)", () => {
	it("keeps every top-level property name as an own key of a plain object, at any size bound", () => {
		const names = fc.uniqueArray(
			fc.oneof(fc.constantFrom("__proto__", "constructor", "toString", "hasOwnProperty"), fc.string()),
			{ maxLength: 12 },
		);
		fc.assert(
			fc.property(names, fc.integer({ min: 40, max: 6_000 }), (keys, maxBytes) => {
				const properties = Object.fromEntries(
					keys.map((key) => [key, { type: "string", description: "d".repeat(50) }]),
				);
				// Parsed from JSON, as a server's schema is.
				const schema = JSON.parse(JSON.stringify({ type: "object", properties })) as Record<string, unknown>;
				const result = normalizeMcpInputSchema(schema, { maxBytes }).properties as Record<string, unknown>;
				expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
				expect(Object.keys(result).sort()).toEqual([...keys].sort());
			}),
		);
	});
});
