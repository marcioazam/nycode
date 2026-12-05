// parseToolCallArguments unwraps a root that is a JSON string holding an object (one level), and rejects the rest.

import { describe, expect, it } from "vitest";
import { parseToolCallArguments } from "../../../src/utils/json/json-parse.ts";

describe("parseToolCallArguments with a serialized root", () => {
	it("unwraps a string that holds an object", () => {
		expect(parseToolCallArguments(JSON.stringify(JSON.stringify({ path: "a.ts", limit: 2 })))).toEqual({
			arguments: { path: "a.ts", limit: 2 },
		});
	});

	it("unwraps one level only", () => {
		const twice = JSON.stringify(JSON.stringify(JSON.stringify({ a: 1 })));
		const result = parseToolCallArguments(twice);
		expect(result.arguments).toEqual({});
		expect(result.argumentsError).toContain("Tool arguments must be a JSON object");
	});

	it("rejects a string that is not JSON, or holds an array or a scalar", () => {
		for (const inner of ["hello", "[1,2]", "42", "null"]) {
			const result = parseToolCallArguments(JSON.stringify(inner));
			expect(result.arguments).toEqual({});
			expect(result.argumentsError).toContain("Tool arguments must be a JSON object");
		}
	});

	it("keeps a plain object root as it was", () => {
		expect(parseToolCallArguments('{"a":1}')).toEqual({ arguments: { a: 1 } });
	});
});
