import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	normalizeToolName,
	parseCommandFile,
	parseToolGrants,
} from "../../../../src/extensions/_shared/commands/command-file.ts";

describe("command-file prototype-property safety", () => {
	it("treats Object.prototype property names as plain tool names without crashing", () => {
		expect(normalizeToolName("toString")).toBe("tostring");
		expect(normalizeToolName("constructor")).toBe("constructor");
		expect(normalizeToolName("valueOf(foo)")).toBe("valueof");

		const grants = parseToolGrants("constructor, toString(src/**), valueOf, Read(docs/**)");
		expect(grants).toBeDefined();
		expect(grants?.tools).toContain("constructor");
		expect(grants?.tools).toContain("tostring");
		expect(grants?.tools).toContain("read");
		expect(grants?.pathRules?.read).toEqual(["docs/**"]);
	});

	it("property: parseToolGrants and parseCommandFile never throw on arbitrary strings", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 120 }), (raw) => {
				const grants = parseToolGrants(raw);
				expect(grants).toBeDefined();
				expect(Array.isArray(grants?.tools)).toBe(true);
				const parsed = parseCommandFile(raw);
				expect(typeof parsed.body).toBe("string");
				expect(typeof parsed.description).toBe("string");
			}),
			{ numRuns: 60 },
		);
	});
});
