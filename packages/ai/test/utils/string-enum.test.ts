import { describe, expect, it } from "vitest";
import { StringEnum } from "../../src/utils/string-enum.ts";

describe("StringEnum", () => {
	it("builds a plain string enum schema", () => {
		expect(StringEnum(["a", "b"])).toEqual({ type: "string", enum: ["a", "b"] });
	});

	it("adds a description and a default when given", () => {
		expect(StringEnum(["a", "b"], { description: "pick one", default: "b" })).toEqual({
			type: "string",
			enum: ["a", "b"],
			description: "pick one",
			default: "b",
		});
	});

	// A falsy default is still a default: `""` used to be dropped by a truthiness check.
	it("keeps an empty-string default", () => {
		const schema = StringEnum(["", "x"], { default: "" });
		expect(schema).toHaveProperty("default", "");
	});

	it("leaves out an empty description and an absent default", () => {
		const schema = StringEnum(["a"], { description: "" });
		expect(Object.keys(schema)).toEqual(["type", "enum"]);
	});
});
