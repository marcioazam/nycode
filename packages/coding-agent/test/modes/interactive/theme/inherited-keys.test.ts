// Lookups keyed by user-controlled text must answer only for their own keys, never for `Object.prototype` names.
import { describe, expect, it } from "vitest";
import { getLanguageFromPath } from "../../../../src/modes/interactive/theme/highlight/language-from-path.ts";
import { resolveVarRefs } from "../../../../src/modes/interactive/theme/resolve/color-resolution.ts";

describe("inherited object keys", () => {
	// U03-F25-006: without the fix a file named `x.constructor` got the Object constructor function as its language.
	it("getLanguageFromPath ignores extensions named like inherited keys", () => {
		expect(getLanguageFromPath("notes.constructor")).toBeUndefined();
		expect(getLanguageFromPath("notes.__proto__")).toBeUndefined();
		expect(getLanguageFromPath("src/app.ts")).toBe("typescript");
		expect(getLanguageFromPath("Makefile")).toBe("makefile");
	});

	// U03-F25-007: without the fix `toString` passed the `in` check and crashed with "value.startsWith is not a function".
	it("resolveVarRefs reports a reference named like an inherited key as not found", () => {
		expect(() => resolveVarRefs("toString", {})).toThrow("Variable reference not found: toString");
		expect(resolveVarRefs("accent", { accent: "#112233" })).toBe("#112233");
	});
});
