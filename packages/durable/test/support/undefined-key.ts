// Tool code is plain JavaScript at run time and can put a property with the value `undefined` in what it returns. The
// types forbid that under `exactOptionalPropertyTypes`, so a test of how the Harness reads such objects defines the
// property instead of writing it in a literal.

/** `value` with an own enumerable property `key` whose value is `undefined`. */
export function withUndefinedKey<T extends object>(value: T, key: string): T {
	Object.defineProperty(value, key, { value: undefined, enumerable: true, writable: true, configurable: true });
	return value;
}
