// TypeBox 1.3.27's Value.Convert tests for arrays, intersections, objects, records, tuples and unions
// (test/typebox/runtime/value/convert, MIT, (c) Haydn Paterson), ported to the conversion pass of nycode-schema's
// coercion (harness: typebox-convert.ts).

import { Type } from "typebox";
import { describe, it } from "vitest";
import { Assert, Convert, Value } from "./typebox-convert.ts";

describe("Value.Convert.Array", () => {
	it("Should Convert 1", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, [1, 3.14, "1", "3.14", true, false, "true", "false", "hello"]);
		Assert.IsEqual(R, [1, 3.14, 1, 3.14, 1, 0, 1, 0, "hello"]);
	});
	it("Should Convert 2", () => {
		const T = Type.Array(Type.Boolean());
		const R = Value.Convert(T, [1, 3.14, "1", "3.14", true, false, "true", "false", "hello"]);
		Assert.IsEqual(R, [true, 3.14, true, "3.14", true, false, true, false, "hello"]);
	});
	it("Should Convert 3", () => {
		const T = Type.Array(Type.String());
		const R = Value.Convert(T, [1, 3.14, "1", "3.14", true, false, "true", "false", "hello"]);
		Assert.IsEqual(R, ["1", "3.14", "1", "3.14", "true", "false", "true", "false", "hello"]);
	});
	// ------------------------------------------------------------------
	// Added support for Array coercion
	//
	// https://github.com/sinclairzx81/typebox/issues/1469
	// ------------------------------------------------------------------
	it("Should Convert 4", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, "1");
		Assert.IsEqual(R, [1]);
	});
	it("Should Convert 5", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, []);
		Assert.IsEqual(R, []);
	});
	it("Should Convert 6", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, 42);
		Assert.IsEqual(R, [42]);
	});
	it("Should Convert 7", () => {
		const T = Type.Array(Type.Boolean());
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, [true]);
	});
	it("Should Convert 8", () => {
		const T = Type.Array(Type.Null());
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, [null]);
	});
	it("Should Convert 9", () => {
		const T = Type.Array(Type.Unknown());
		const R = Value.Convert(T, undefined);
		Assert.IsEqual(R, [undefined]);
	});
	it("Should Convert 10", () => {
		const T = Type.Array(Type.BigInt());
		const R = Value.Convert(T, 1n);
		Assert.IsEqual(R, [1n]);
	});
	it("Should Convert 11", () => {
		const T = Type.Array(Type.Object({}));
		const R = Value.Convert(T, {});
		Assert.IsEqual(R, [{}]);
	});
	it("Should Convert 12", () => {
		const T = Type.Array(Type.Object({ x: Type.Number() }));
		const R = Value.Convert(T, { x: 1 });
		Assert.IsEqual(R, [{ x: 1 }]);
	});
	it("Should Convert 13", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, "42");
		Assert.IsEqual(R, [42]);
	});
	it("Should Convert 14", () => {
		const T = Type.Array(Type.Boolean());
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, [true]);
	});
	it("Should Convert 15", () => {
		const T = Type.Array(Type.Boolean());
		const R = Value.Convert(T, 0);
		Assert.IsEqual(R, [false]);
	});
	it("Should Convert 16", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, "hello");
		Assert.IsEqual(R, ["hello"]);
	});
	it("Should Convert 17", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, [1]);
		Assert.IsEqual(R, [1]);
	});
	it("Should Convert 18", () => {
		const T = Type.Array(Type.Array(Type.Number()));
		const R = Value.Convert(T, [1, 2, 3]);
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 19", () => {
		const T = Type.Array(Type.Number());
		const R = Value.Convert(T, { 0: 1, length: 1 });
		Assert.IsEqual(R, [{ 0: 1, length: 1 }]);
	});
	it("Should Convert 20", () => {
		const T = Type.Array(Type.Array(Type.Number()));
		const R = Value.Convert(T, 42);
		Assert.IsTrue(Value.Check(T, R));
	});
	// ------------------------------------------------------------------
	// Union
	// ------------------------------------------------------------------
	it("Should Convert 21", () => {
		const T = Type.Array(Type.Union([Type.Number(), Type.String()]));
		const R = Value.Convert(T, 1);
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 22", () => {
		const T = Type.Array(Type.Union([Type.Number(), Type.String()]));
		const R = Value.Convert(T, "hello");
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 23", () => {
		const T = Type.Array(Type.Union([Type.Number(), Type.String()]));
		const R = Value.Convert(T, [1, "hello", true, "3.14"]);
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 24", () => {
		const T = Type.Union([Type.Array(Type.Number()), Type.String()]);
		const R = Value.Convert(T, "1");
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 25", () => {
		const T = Type.Array(Type.Union([Type.Array(Type.Number()), Type.String()]));
		const R = Value.Convert(T, 42);
		Assert.IsTrue(Value.Check(T, R));
	});
	// ------------------------------------------------------------------
	// Embedded Intersect
	// ------------------------------------------------------------------
	it("Should Convert 26", () => {
		const T = Type.Array(Type.Intersect([Type.Object({ x: Type.Number() }), Type.Object({ y: Type.Number() })]));
		const R = Value.Convert(T, { x: 1, y: 2 });
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 27", () => {
		const T = Type.Array(Type.Intersect([Type.Object({ x: Type.Number() }), Type.Object({ y: Type.Number() })]));
		const R = Value.Convert(T, [
			{ x: "1", y: "2" },
			{ x: "3", y: "4" },
		]);
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 28", () => {
		const T = Type.Intersect([Type.Array(Type.Number()), Type.Array(Type.Number())]);
		const R = Value.Convert(T, 42);
		Assert.IsTrue(Value.Check(T, R));
	});
	it("Should Convert 29", () => {
		const T = Type.Intersect([Type.Array(Type.Number()), Type.Object({ x: Type.Number() })]);
		const R = Value.Convert(T, 42);
		Assert.IsFalse(Value.Check(T, R));
	});
});

describe("Value.Convert.Intersect", () => {
	it("Should Convert intersected objects", () => {
		const T = Type.Intersect([Type.Object({ x: Type.Number() }), Type.Object({ y: Type.Number() })]);
		const R = Value.Convert(T, { x: "1", y: "2" });
		Assert.IsEqual(R, { x: 1, y: 2 });
	});
	// ----------------------------------------------------------------
	// Intersection Complex
	// ----------------------------------------------------------------
	it("Should complex intersect 1", () => {
		const T = Type.Intersect([Type.Number(), Type.Object({ x: Type.Number() }), Type.Object({ y: Type.Number() })]);
		const R = Value.Convert(T, { x: "1", y: "2" });
		Assert.IsEqual(R, { x: 1, y: 2 });
	});
	it("Should complex intersect 2", () => {
		const T = Type.Intersect([Type.Object({ x: Type.Number() }), Type.Object({ y: Type.Number() }), Type.Number()]);
		const R = Value.Convert(T, { x: "3", y: "4" });
		Assert.IsEqual(R, { x: 3, y: 4 });
	});
	// Differs from TypeBox: allOf converts with each member in turn; TypeBox first merges an intersection into one object and drops the number.
	it("Should complex intersect 3", () => {
		const T = Type.Intersect([
			Type.Number(), // lost in Evaluate
			Type.Object({ x: Type.Number() }),
			Type.Object({ y: Type.Number() }),
		]);
		const R = Value.Convert(T, "123");
		Assert.IsEqual(R, 123);
	});
});

describe("Value.Convert.Object", () => {
	it("Should Convert 1", () => {
		const T = Type.Object({
			x: Type.Number(),
			y: Type.Boolean(),
			z: Type.Boolean(),
		});
		const R = Value.Convert(T, { x: "42", y: "true", z: "hello" });
		Assert.IsEqual(R, { x: 42, y: true, z: "hello" });
	});
	it("Should Convert 2", () => {
		const T = Type.Object({
			x: Type.Number(),
			y: Type.Boolean(),
		});
		const R = Value.Convert(T, { x: "42", y: "true", z: "hello" });
		Assert.IsEqual(R, { x: 42, y: true, z: "hello" });
	});
	it("Should Convert 3", () => {
		const T = Type.Object({ x: Type.Number() });
		const R = Value.Convert(T, {});
		Assert.IsEqual(R, {});
	});
	it("Should Convert 4", () => {
		const T = Type.Object(
			{ x: Type.Number() },
			{
				additionalProperties: Type.Null(),
			},
		);
		const R = Value.Convert(T, { x: "1", y: 0 });
		Assert.IsEqual(R, { x: 1, y: null });
	});
	// ------------------------------------------------------------------
	// IsOptionalUndefined
	//
	// https://github.com/sinclairzx81/typebox/issues/1336#issuecomment-3312808962
	// ------------------------------------------------------------------
	it("Should Convert 5", () => {
		const T = Type.Object({ x: Type.Optional(Type.Number()) });
		const R = Value.Convert(T, { x: 1 });
		Assert.IsEqual(R, { x: 1 });
	});
	it("Should Convert 6", () => {
		const T = Type.Object({ x: Type.Optional(Type.Number()) });
		const R = Value.Convert(T, { x: "1" });
		Assert.IsEqual(R, { x: 1 });
	});
	it("Should Convert 7", () => {
		const T = Type.Object({ x: Type.Optional(Type.Number()) });
		const R = Value.Convert(T, { x: undefined });
		Assert.IsEqual(R, { x: undefined });
	});
});

describe("Value.Convert.Record", () => {
	it("Should Convert 1", () => {
		const T = Type.Record(Type.String(), Type.Number());
		const R = Value.Convert(T, { x: "42", y: "24", z: "hello" });
		Assert.IsEqual(R, { x: 42, y: 24, z: "hello" });
	});
	// ----------------------------------------------------------------
	// https://github.com/sinclairzx81/typebox/issues/930
	// ----------------------------------------------------------------
	it("Should Convert 2", () => {
		const T = Type.Union([Type.Null(), Type.Record(Type.Number(), Type.Any())]);
		const R = Value.Convert(T, {});
		Assert.IsEqual(R, {});
	});
	it("Should Convert 3", () => {
		const T = Type.Union([Type.Record(Type.Number(), Type.Any()), Type.Null()]);
		const R = Value.Convert(T, {});
		Assert.IsEqual(R, {});
	});
	it("Should Convert 4", () => {
		const T = Type.Union([Type.Null(), Type.Record(Type.Number(), Type.Any())]);
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 5", () => {
		const T = Type.Union([Type.Record(Type.Number(), Type.Any()), Type.Null()]);
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 6", () => {
		const T = Type.Union([Type.Null(), Type.Record(Type.Number(), Type.Any())]);
		const R = Value.Convert(T, "NULL");
		Assert.IsEqual(R, null);
	});
	it("Should Convert 7", () => {
		const T = Type.Union([Type.Record(Type.Number(), Type.Any()), Type.Null()]);
		const R = Value.Convert(T, "NULL");
		Assert.IsEqual(R, null);
	});
	it("Should Convert 8", () => {
		const T = Type.Record(Type.Number(), Type.Number(), {
			additionalProperties: Type.Null(),
		});
		const R = Value.Convert(T, { "0": "1", x: 0 });
		Assert.IsEqual(R, { "0": 1, x: null });
	});
});

describe("Value.Convert.Tuple", () => {
	it("Should Convert 1", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, ["1", "true"]);
		Assert.IsEqual(R, [1, 1]);
	});
	it("Should Convert 2", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, ["1"]);
		Assert.IsEqual(R, [1]);
	});
	it("Should Convert 3", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, ["1", "2", "3"]);
		Assert.IsEqual(R, [1, 2, "3"]);
	});
	it("Should Convert 4", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, "not an array");
		Assert.IsEqual(R, "not an array");
	});
	it("Should Convert 5", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, 42);
		Assert.IsEqual(R, 42);
	});
	it("Should Convert 6", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, null);
	});
	it("Should Convert 7", () => {
		const T = Type.Tuple([Type.Number(), Type.Number()]);
		const R = Value.Convert(T, { 0: "1", 1: "2" });
		Assert.IsEqual(R, { 0: "1", 1: "2" });
	});
});

describe("Value.Convert.Union", () => {
	it("Should Convert 1", () => {
		const T = Type.Object({
			x: Type.Union([Type.Number(), Type.Null()]),
		});
		const R0 = Value.Convert(T, { x: "42" });
		const R1 = Value.Convert(T, { x: "null" });
		const R2 = Value.Convert(T, { x: "hello" });
		Assert.IsEqual(R0, { x: 42 });
		Assert.IsEqual(R1, { x: null });
		Assert.IsEqual(R2, { x: "hello" });
	});
	it("Should Convert 2", () => {
		const T = Type.Object({
			x: Type.Union([Type.Boolean(), Type.Number()]),
		});
		const R = Value.Convert(T, { x: "1" });
		Assert.IsEqual(R, { x: true });
	});

	// ----------------------------------------------------------------
	// https://github.com/sinclairzx81/typebox/issues/787
	// ----------------------------------------------------------------
	it("Should Convert 3", () => {
		const T = Type.Intersect([
			Type.Union([Type.Object({ a: Type.Number() }), Type.Object({ b: Type.Number() })]),
			Type.Object({ c: Type.Number() }),
		]);
		const R0 = Convert(T, { a: "1", c: "2" });
		const R1 = Convert(T, { b: "1", c: "2" });
		const R2 = Convert(T, { a: "1", b: "2", c: "3" });
		Assert.IsEqual(R0, { a: 1, c: 2 });
		Assert.IsEqual(R1, { b: 1, c: 2 });
		Assert.IsEqual(R2, { a: 1, b: "2", c: 3 }); // note: matching on first
	});
	// ----------------------------------------------------------------
	// https://github.com/sinclairzx81/typebox/issues/1295
	// ----------------------------------------------------------------
	it("Should guard against Array conversion in Object", () => {
		const T = Type.Union([
			Type.Object({
				type: Type.Literal("A"),
				values: Type.Union([Type.String(), Type.Number()]),
			}),
			Type.Object({
				type: Type.Literal("B"),
				values: Type.String(),
			}),
		]);
		const converted = Value.Convert(T, [{ type: "A", values: 1 }]);
		Assert.IsEqual(converted, [{ type: "A", values: 1 }]);
	});
	it("Should guard against Array conversion in Record", () => {
		const T = Type.Union([
			Type.Record(Type.String({ pattern: "^values$" }), Type.Union([Type.String(), Type.Number()])),
			Type.Record(Type.String({ pattern: "^type$" }), Type.Union([Type.String(), Type.Number()])),
		]);
		const converted = Value.Convert(T, [{ type: "A", values: 1 }]);
		Assert.IsEqual(converted, [{ type: "A", values: 1 }]);
	});
});
