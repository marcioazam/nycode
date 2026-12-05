// biome-ignore-all lint/correctness/noPrecisionLoss: the original tests' literal, kept as written.
// TypeBox 1.3.27's Value.Convert tests for booleans, integers and numbers (test/typebox/runtime/value/convert, MIT, (c)
// Haydn Paterson), ported to the conversion pass of nycode-schema's coercion (harness: typebox-convert.ts).

import { Type } from "typebox";
import { describe, it } from "vitest";
import { Assert, Value } from "./typebox-convert.ts";

describe("Value.Convert.Boolean", () => {
	it("Should Convert 1", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, "1");
		Assert.IsEqual(R, true);
	});
	it("Should Convert 2", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, "3.14");
		Assert.IsEqual(R, "3.14");
	});
	it("Should Convert 3", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, true);
	});
	it("Should Convert 4", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, "false");
		Assert.IsEqual(R, false);
	});
	it("Should Convert 5", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, 1);
		Assert.IsEqual(R, true);
	});
	it("Should Convert 6", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, 3.14);
		Assert.IsEqual(R, 3.14);
	});
	it("Should Convert 7", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, 1.1);
		Assert.IsEqual(R, 1.1);
	});
	it("Should Convert 8", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	it("Should Convert 9", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, false);
	});
	// ----------------------------------------------------------
	// Casts
	// ----------------------------------------------------------
	it("Should Convert 10", () => {
		const value = "hello";
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, "hello");
	});
	it("Should Convert 11", () => {
		const value = "true";
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 12", () => {
		const value = "TRUE";
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 13", () => {
		const value = "false";
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, false);
	});
	it("Should Convert 14", () => {
		const value = "0";
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, false);
	});
	it("Should Convert 15", () => {
		const value = "1";
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 16", () => {
		const value = "0";
		const result = Value.Convert(Type.Boolean({ default: true }), value);
		Assert.IsEqual(result, false);
	});
	it("Should Convert 17", () => {
		const value = "1";
		const result = Value.Convert(Type.Boolean({ default: false }), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 18", () => {
		const value = "2";
		const result = Value.Convert(Type.Boolean({ default: true }), value);
		Assert.IsEqual(result, "2");
	});
	it("Should Convert 19", () => {
		const value = 0;
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, false);
	});
	it("Should Convert 20", () => {
		const value = 1n;
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 21", () => {
		const value = 1;
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 22", () => {
		const value = 2;
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, 2);
	});
	it("Should Convert 23", () => {
		const value = 0;
		const result = Value.Convert(Type.Boolean({ default: true }), value);
		Assert.IsEqual(result, false);
	});
	it("Should Convert 24", () => {
		const value = 1;
		const result = Value.Convert(Type.Boolean({ default: false }), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 25", () => {
		const value = 2;
		const result = Value.Convert(Type.Boolean({ default: true }), value);
		Assert.IsEqual(result, 2);
	});
	it("Should Convert 26", () => {
		const value = true;
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, true);
	});
	it("Should Convert 27", () => {
		const value = false;
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, false);
	});
	it("Should Convert 28", () => {
		const value = {};
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, {});
	});
	it("Should Convert 29", () => {
		const value: unknown[] = [];
		const result = Value.Convert(Type.Boolean(), value);
		Assert.IsEqual(result, []);
	});
	// ------------------------------------------------------------------
	// Coverage
	// ------------------------------------------------------------------
	it("Should Convert 17", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, BigInt(0));
		Assert.IsEqual(R, false);
	});
	it("Should Convert 18", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, BigInt(1));
		Assert.IsEqual(R, true);
	});
	it("Should Convert 19", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, BigInt(2));
		Assert.IsEqual(R, BigInt(2));
	});
	it("Should Convert 20", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, true);
	});
	it("Should Convert 21", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, false);
	});
	it("Should Convert 22", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, false);
	});
	it("Should Convert 23", () => {
		const T = Type.Boolean();
		const R = Value.Convert(T, undefined);
		Assert.IsEqual(R, false);
	});
});

describe("Value.Convert.Integer", () => {
	it("Should Convert 1", () => {
		const T = Type.Integer();
		const R = Value.Convert(T, "3.14");
		Assert.IsEqual(R, 3);
	});
	it("Should Convert 2", () => {
		const T = Type.Integer();
		const R = Value.Convert(T, "42");
		Assert.IsEqual(R, 42);
	});
	it("Should Convert 3", () => {
		const T = Type.Integer();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, 1);
	});
	it("Should Convert 4", () => {
		const T = Type.Integer();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 5", () => {
		const T = Type.Integer();
		const R = Value.Convert(T, 3.14);
		Assert.IsEqual(R, 3);
	});
	// ----------------------------------------------------------
	// Casts
	// ----------------------------------------------------------
	it("Should Convert 6", () => {
		const value = "hello";
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, "hello");
	});
	it("Should Convert 7", () => {
		const value = "3.14";
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, 3);
	});
	it("Should Convert 8", () => {
		const value = "-0";
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, -0);
	});
	it("Should Convert 9", () => {
		const value = "-100";
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, -100);
	});
	it("Should Convert 10", () => {
		const value = 42;
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, 42);
	});
	it("Should Convert 11", () => {
		const value = true;
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, 1);
	});
	it("Should Convert 12", () => {
		const value = false;
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, 0);
	});
	it("Should Convert 13", () => {
		const value = {};
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, {});
	});
	it("Should Convert 14", () => {
		const value: unknown[] = [];
		const result = Value.Convert(Type.Integer(), value);
		Assert.IsEqual(result, []);
	});
	// ----------------------------------------------------------
	// https://github.com/sinclairzx81/typebox/issues/1147
	// ----------------------------------------------------------
	it("Should Convert 15", () => {
		const N = 1738213389080;
		const R = Value.Convert(Type.Integer(), N);
		Assert.IsEqual(R, N);
	});
	it("Should Convert 16", () => {
		const N = 1738213389080.5555;
		const R = Value.Convert(Type.Integer(), N);
		Assert.IsEqual(R, 1738213389080);
	});
	it("Should Convert 17", () => {
		const N = "1738213389080";
		const R = Value.Convert(Type.Integer(), N);
		Assert.IsEqual(R, 1738213389080);
	});
	it("Should Convert 18", () => {
		const N = "1738213389080.555";
		const R = Value.Convert(Type.Integer(), N);
		Assert.IsEqual(R, 1738213389080);
	});
});

describe("Value.Convert.Number", () => {
	it("Should Convert 1", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "3.14");
		Assert.IsEqual(R, 3.14);
	});
	it("Should Convert 2", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "42");
		Assert.IsEqual(R, 42);
	});
	it("Should Convert 3", () => {
		const T = Type.Number();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, 1);
	});
	it("Should Convert 4", () => {
		const T = Type.Number();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 5", () => {
		const T = Type.Number();
		const R = Value.Convert(T, 3.14);
		Assert.IsEqual(R, 3.14);
	});
	// ----------------------------------------------------------
	// Casts
	// ----------------------------------------------------------
	it("Should Convert 6", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "hello");
		Assert.IsEqual(R, "hello");
	});
	it("Should Convert 7", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "3.14");
		Assert.IsEqual(R, 3.14);
	});
	it("Should Convert 8", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "-0");
		Assert.IsEqual(R, -0);
	});
	it("Should Convert 9", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "-100");
		Assert.IsEqual(R, -100);
	});
	it("Should Convert 10", () => {
		const T = Type.Number();
		const R = Value.Convert(T, 42);
		Assert.IsEqual(R, 42);
	});
	it("Should Convert 11", () => {
		const T = Type.Number();
		const R = Value.Convert(T, true);
		Assert.IsEqual(R, 1);
	});
	it("Should Convert 12", () => {
		const T = Type.Number();
		const R = Value.Convert(T, false);
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 13", () => {
		const T = Type.Number();
		const R = Value.Convert(T, {});
		Assert.IsEqual(R, {});
	});
	it("Should Convert 14", () => {
		const T = Type.Number();
		const R = Value.Convert(T, []);
		Assert.IsEqual(R, []);
	});
	// ------------------------------------------------------------------
	// Coverage
	// ------------------------------------------------------------------
	it("Should Convert 10", () => {
		const T = Type.Number();
		const R = Value.Convert(T, BigInt(0));
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 11", () => {
		const T = Type.Number();
		const R = Value.Convert(T, BigInt(10000000000000000000000000000000000000000000000000000));
		Assert.IsEqual(R, BigInt(10000000000000000000000000000000000000000000000000000));
	});
	it("Should Convert 12", () => {
		const T = Type.Number();
		const R = Value.Convert(T, null);
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 13", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "false");
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 14", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "true");
		Assert.IsEqual(R, 1);
	});
	it("Should Convert 15", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "123");
		Assert.IsEqual(R, 123);
	});
	it("Should Convert 16", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "123.456");
		Assert.IsEqual(R, 123.456);
	});
	it("Should Convert 17", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "123.456");
		Assert.IsEqual(R, 123.456);
	});
	it("Should Convert 18", () => {
		const T = Type.Number();
		const R = Value.Convert(T, "123n");
		Assert.IsEqual(R, 123);
	});
	it("Should Convert 19", () => {
		const T = Type.Number();
		const R = Value.Convert(T, undefined);
		Assert.IsEqual(R, 0);
	});
	it("Should Convert 20", () => {
		const T = Type.Number();
		const R = Value.Convert(T, `90071992547409910n`); // trailing 0 too large
		Assert.IsEqual(R, "90071992547409910n");
	});
});
