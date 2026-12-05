// biome-ignore-all lint/suspicious/noTemplateCurlyInString: TypeBox template literal syntax, as in the original tests.
// TypeBox 1.3.27's Value.Convert tests for literals, enums, null, strings, template literals and the any, unknown and
// never types (test/typebox/runtime/value/convert, MIT, (c) Haydn Paterson), ported to the conversion pass of
// nycode-schema's coercion (harness: typebox-convert.ts).

import { Type } from "typebox";
import { describe, it } from "vitest";
import { Assert, Value } from "./typebox-convert.ts";

describe("Value.Convert.Any", () => {
	it("Should Convert 1", () => {
		const T = Type.Any();
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 2", () => {
		const T = Type.Any();
		const R = Value.Convert(T, undefined);
		Assert.IsEqual(R, undefined);
	});
	it("Should Convert 3", () => {
		const T = Type.Any();
		const R = Value.Convert(T, "hello");
		Assert.IsEqual(R, "hello");
	});
	it("Should Convert 4", () => {
		const T = Type.Any();
		const R = Value.Convert(T, 42);
		Assert.IsEqual(R, 42);
	});
	it("Should Convert 5", () => {
		const T = Type.Any();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	it("Should Convert 6", () => {
		const T = Type.Any();
		const R = Value.Convert(T, { x: 1 });
		Assert.IsEqual(R, { x: 1 });
	});
	it("Should Convert 7", () => {
		const T = Type.Any();
		const R = Value.Convert(T, [1, 2, 3]);
		Assert.IsEqual(R, [1, 2, 3]);
	});
	// Skipped: the schema or the value has no JSON form.
	it.skip("Should Convert 8", () => {
		const S = Symbol("x-symbol");
		const T = Type.Symbol();
		const R = Value.Convert(T, S);
		Assert.IsEqual(R, S);
	});
});

describe("Value.Convert.Enum", () => {
	it("Should Convert 1", () => {
		const T = Type.Object({
			x: Type.Enum([1, 2, "hello"]),
		});
		const R0 = Value.Convert(T, { x: "1" });
		const R1 = Value.Convert(T, { x: "2" });
		const R2 = Value.Convert(T, { x: "hello" });
		const R3 = Value.Convert(T, { x: "world" });
		Assert.IsEqual(R0, { x: 1 });
		Assert.IsEqual(R1, { x: 2 });
		Assert.IsEqual(R2, { x: "hello" });
		Assert.IsEqual(R3, { x: "world" });
	});
});

describe("Value.Convert.Literal", () => {
	it("LiteralString: Should convert 1", () => {
		const T = Type.Literal("1");
		const R = Value.Convert(T, 1);
		Assert.IsEqual(R, "1");
	});
	it("LiteralString: Should convert 2", () => {
		const T = Type.Literal("1");
		const R = Value.Convert(T, 2);
		Assert.IsEqual(R, 2);
	});
	it("LiteralString: Should convert 3", () => {
		const T = Type.Literal("true");
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, "true");
	});
	// ------------------------------------------------------------------
	// LiteralNumber
	// ------------------------------------------------------------------
	it("LiteralNumber: Should convert 1", () => {
		const T = Type.Literal(3.14);
		const R = Value.Convert(T, "3.14");
		Assert.IsEqual(R, 3.14);
	});
	it("LiteralNumber: Should convert 2", () => {
		const T = Type.Literal(3.14);
		const R = Value.Convert(T, "3.15");
		Assert.IsEqual(R, "3.15");
	});
	it("LiteralNumber: Should convert 3", () => {
		const T = Type.Literal(1);
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, 1);
	});
	it("LiteralNumber: Should convert 4", () => {
		const T = Type.Literal(0);
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, 0);
	});
	it("LiteralNumber: Should convert 5", () => {
		const T = Type.Literal(2);
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	// ------------------------------------------------------------------
	// LiteralBoolean
	// ------------------------------------------------------------------
	it("LiteralBoolean: Should convert 1", () => {
		const T = Type.Literal(true);
		const R = Value.Convert(T, 3.14);
		Assert.IsEqual(R, 3.14);
	});
	it("LiteralBoolean: Should convert 2", () => {
		const T = Type.Literal(true);
		const R = Value.Convert(T, 1);
		Assert.IsEqual(R, true);
	});
	it("LiteralBoolean: Should convert 3", () => {
		const T = Type.Literal(true);
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, true);
	});
	it("LiteralBoolean: Should convert 4", () => {
		const T = Type.Literal(false);
		const R = Value.Convert(T, "false");
		Assert.IsEqual(R, false);
	});
	it("LiteralBoolean: Should convert 5", () => {
		const T = Type.Literal(true);
		const R = Value.Convert(T, "1");
		Assert.IsEqual(R, true);
	});
	it("LiteralBoolean: Should convert 6", () => {
		const T = Type.Literal(false);
		const R = Value.Convert(T, "0");
		Assert.IsEqual(R, false);
	});
	it("LiteralBoolean: Should convert 7", () => {
		const T = Type.Literal(false);
		const R = Value.Convert(T, "2");
		Assert.IsEqual(R, "2");
	});
	// ------------------------------------------------------------------
	// LiteralBigInt
	// ------------------------------------------------------------------
	it("LiteralBigInt: Should convert 1", () => {
		const T = Type.Literal(100n);
		const R = Value.Convert(T, 100n);
		Assert.IsEqual(R, 100n);
	});
	it("LiteralBigInt: Should convert 2", () => {
		const T = Type.Literal(100n);
		const R = Value.Convert(T, 100);
		Assert.IsEqual(R, 100n);
	});
	it("LiteralBigInt: Should convert 3", () => {
		const T = Type.Literal(1n);
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, 1n);
	});
	it("LiteralBigInt: Should convert 4", () => {
		const T = Type.Literal(0n);
		const R = Value.Convert(T, "false");
		Assert.IsEqual(R, 0n);
	});
	it("LiteralBigInt: Should convert 5", () => {
		const T = Type.Literal(1n);
		const R = Value.Convert(T, "1");
		Assert.IsEqual(R, 1n);
	});
	it("LiteralBigInt: Should convert 6", () => {
		const T = Type.Literal(0n);
		const R = Value.Convert(T, "0");
		Assert.IsEqual(R, 0n);
	});
	it("LiteralBigInt: Should convert 7", () => {
		const T = Type.Literal(100n);
		const R = Value.Convert(T, "2");
		Assert.IsEqual(R, "2");
	});
	// ------------------------------------------------------------------
	// LiteralBigInt
	// ------------------------------------------------------------------
	it("LiteralBigInt: Should convert 1", () => {
		const T = Type.Literal(100n);
		const R = Value.Convert(T, 100n);
		Assert.IsEqual(R, 100n);
	});
	it("LiteralBigInt: Should convert 2", () => {
		const T = Type.Literal(100n);
		const R = Value.Convert(T, 100);
		Assert.IsEqual(R, 100n);
	});
	it("LiteralBigInt: Should convert 3", () => {
		const T = Type.Literal(1n);
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, 1n);
	});
	it("LiteralBigInt: Should convert 4", () => {
		const T = Type.Literal(0n);
		const R = Value.Convert(T, "false");
		Assert.IsEqual(R, 0n);
	});
	it("LiteralBigInt: Should convert 5", () => {
		const T = Type.Literal(1n);
		const R = Value.Convert(T, "1");
		Assert.IsEqual(R, 1n);
	});
	it("LiteralBigInt: Should convert 6", () => {
		const T = Type.Literal(0n);
		const R = Value.Convert(T, "0");
		Assert.IsEqual(R, 0n);
	});
	it("LiteralBigInt: Should convert 7", () => {
		const T = Type.Literal(100n);
		const R = Value.Convert(T, "2");
		Assert.IsEqual(R, "2");
	});
});

describe("Value.Convert.Never", () => {
	it("Should not 1", () => {
		const T = Type.Never();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	it("Should not 2", () => {
		const T = Type.Never();
		const R = Value.Convert(T, 42);
		Assert.IsEqual(R, 42);
	});
	it("Should not 3", () => {
		const T = Type.Never();
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, "true");
	});
});

describe("Value.Convert.Null", () => {
	it("Should Convert 1", () => {
		const T = Type.Null();
		const R = Value.Convert(T, "null");
		Assert.IsEqual(R, null);
	});
	it("Should Convert 2", () => {
		const T = Type.Null();
		const R = Value.Convert(T, "NULL");
		Assert.IsEqual(R, null);
	});
	it("Should Convert 3", () => {
		const T = Type.Null();
		const R = Value.Convert(T, "nil");
		Assert.IsEqual(R, "nil");
	});
	it("Should Convert 4", () => {
		const T = Type.Null();
		const R = Value.Convert(T, "undefined");
		Assert.IsEqual(R, null);
	});
	it("Should Convert 5", () => {
		const T = Type.Null();
		const R = Value.Convert(T, "hello");
		Assert.IsEqual(R, "hello");
	});
	it("Should Convert 6", () => {
		const T = Type.Null();
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 7", () => {
		const T = Type.Null();
		const R = Value.Convert(T, 0);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 8", () => {
		const T = Type.Null();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 9", () => {
		const T = Type.Null();
		const R = Value.Convert(T, "");
		Assert.IsEqual(R, null);
	});
	// ------------------------------------------------------------------
	// Coverage
	// ------------------------------------------------------------------
	it("Should Convert 10", () => {
		const T = Type.Null();
		const R = Value.Convert(T, BigInt(0));
		Assert.IsEqual(R, null);
	});
	it("Should Convert 11", () => {
		const T = Type.Null();
		const R = Value.Convert(T, BigInt(1));
		Assert.IsEqual(R, BigInt(1));
	});
	it("Should Convert 12", () => {
		const T = Type.Null();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 13", () => {
		const T = Type.Null();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	it("Should Convert 14", () => {
		const T = Type.Null();
		const R = Value.Convert(T, 0);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 15", () => {
		const T = Type.Null();
		const R = Value.Convert(T, 1);
		Assert.IsEqual(R, 1);
	});
	it("Should Convert 16", () => {
		const T = Type.Null();
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 17", () => {
		const T = Type.Null();
		const R = Value.Convert(T, undefined);
		Assert.IsEqual(R, null);
	});
	// Skipped: the schema or the value has no JSON form.
	it.skip("Should Convert 18", () => {
		const T = Type.Null();
		const S = Symbol("hello");
		const R = Value.Convert(T, S);
		Assert.IsEqual(R, S);
	});
});

describe("Value.Convert.String", () => {
	it("Should Convert 1", () => {
		const T = Type.String();
		const R = Value.Convert(T, 3.14);
		Assert.IsEqual(R, "3.14");
	});
	it("Should Convert 2", () => {
		const T = Type.String();
		const R = Value.Convert(T, 3);
		Assert.IsEqual(R, "3");
	});
	it("Should Convert 3", () => {
		const T = Type.String();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, "true");
	});
	it("Should Convert 4", () => {
		const T = Type.String();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, "false");
	});
	it("Should Convert 5", () => {
		const T = Type.String();
		const R = Value.Convert(T, BigInt(12345));
		Assert.IsEqual(R, "12345");
	});
	// ----------------------------------------------------------
	// Casts
	// ----------------------------------------------------------
	it("Should Convert 6", () => {
		const T = Type.String();
		const R = Value.Convert(T, "hello");
		Assert.IsEqual(R, "hello");
	});
	it("Should Convert 7", () => {
		const T = Type.String();
		const R = Value.Convert(T, 42);
		Assert.IsEqual(R, "42");
	});
	it("Should Convert 8", () => {
		const T = Type.String();
		const R = Value.Convert(T, 42n);
		Assert.IsEqual(R, "42");
	});
	it("Should Convert 9", () => {
		const T = Type.String();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, "true");
	});
	it("Should Convert 10", () => {
		const T = Type.String();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, "false");
	});
	it("Should Convert 11", () => {
		const T = Type.String();
		const R = Value.Convert(T, {});
		Assert.IsEqual(R, {});
	});
	it("Should Convert 12", () => {
		const T = Type.String();
		const R = Value.Convert(T, []);
		Assert.IsEqual(R, []);
	});
	// ------------------------------------------------------------------
	// Coverage
	// ------------------------------------------------------------------
	it("Should Convert 13", () => {
		const T = Type.String();
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, "null");
	});
	it("Should Convert 14", () => {
		const T = Type.String();
		const R = Value.Convert(T, undefined);
		Assert.IsEqual(R, "");
	});
});

describe("Value.Convert.TemplateLiteral", () => {
	// Differs from TypeBox: a template literal is a string with a pattern in JSON Schema; TypeBox converts a finite one as a union of literals.
	it("Should Convert 1", () => {
		const T = Type.TemplateLiteral("${1 | 2 | 3}");
		const R0 = Value.Convert(T, 1);
		const R1 = Value.Convert(T, 2);
		const R2 = Value.Convert(T, 3);
		const R3 = Value.Convert(T, 4);
		Assert.IsEqual(R0, "1");
		Assert.IsEqual(R1, "2");
		Assert.IsEqual(R2, "3");
		Assert.IsEqual(R3, "4");
	});
	// ------------------------------------------------------------------
	// https://github.com/sinclairzx81/typebox/issues/1510
	// ------------------------------------------------------------------
	it("Should Convert 2", () => {
		const T = Type.Object({
			test: Type.TemplateLiteral('${number}${"a"|"b"|"c"}'),
		});
		const R0 = Value.Convert(T, { test: "123b" });
		Assert.IsEqual(R0, { test: "123b" });
	});
});

describe("Value.Convert.Unknown", () => {
	it("Should Convert 1", () => {
		const V = null;
		const T = Type.Unknown();
		const R = Value.Convert(T, V);
		Assert.IsEqual(R, V);
	});
	it("Should Convert 2", () => {
		const V = undefined;
		const T = Type.Unknown();
		const R = Value.Convert(T, V);
		Assert.IsEqual(R, V);
	});
	it("Should Convert 3", () => {
		const V = "hello";
		const T = Type.Unknown();
		const R = Value.Convert(T, V);
		Assert.IsEqual(R, V);
	});
	it("Should Convert 4", () => {
		const V = 42;
		const T = Type.Unknown();
		const R = Value.Convert(T, V);
		Assert.IsEqual(R, V);
	});
	it("Should Convert 5", () => {
		const T = Type.Unknown();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	it("Should Convert 6", () => {
		const T = Type.Unknown();
		const R = Value.Convert(T, { x: 1 });
		Assert.IsEqual(R, { x: 1 });
	});
	it("Should Convert 7", () => {
		const T = Type.Unknown();
		const R = Value.Convert(T, [1, 2, 3]);
		Assert.IsEqual(R, [1, 2, 3]);
	});
});
