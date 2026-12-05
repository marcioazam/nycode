// The harness of the TypeBox Value.Convert test port (typebox-*.test.ts): TypeBox's Value and Assert names over
// nycode-schema's conversion pass. Schemas are still built with TypeBox: its schemas are JSON Schema, and the port
// reads only their JSON structure, never TypeBox's kind marks.

import { expect } from "vitest";
import { Coercer } from "../../src/coerce.ts";
import { Compiler } from "../../src/compile/compiler.ts";
import { formats } from "../../src/formats/index.ts";
import { compile } from "../../src/index.ts";

/** Pass 2 alone, as TypeBox's Value.Convert(schema, value). */
export function Convert(schema: unknown, value: unknown): unknown {
	return new Coercer(new Compiler(schema as object, { formats }, false), schema).convertOnly(value);
}

export const Value = {
	Convert,
	Check: (schema: unknown, value: unknown) => compile(schema as object, { formats }).check(value),
};

export const Assert = {
	IsEqual: (actual: unknown, expected: unknown) => expect(actual).toEqual(expected),
	IsTrue: (value: boolean) => expect(value).toBe(true),
	IsFalse: (value: boolean) => expect(value).toBe(false),
};
