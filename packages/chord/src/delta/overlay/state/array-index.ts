// Array indices and the length and index arguments of array mutators, converted as the language specifies.

/** The array index a property key names, or `undefined` for any other key. */
export function arrayIndex(property: PropertyKey): number | undefined {
	if (typeof property !== "string" || property.length === 0 || property.length > 10) return undefined;
	if (property === "0") return 0;
	const first = property.charCodeAt(0);
	if (first < 49 || first > 57) return undefined;
	let index = first - 48;
	for (let offset = 1; offset < property.length; offset++) {
		const digit = property.charCodeAt(offset) - 48;
		if (digit < 0 || digit > 9) return undefined;
		index = index * 10 + digit;
		if (index >= 4_294_967_295) return undefined;
	}
	return index;
}

/** A valid array length from an assigned value, else a `RangeError`. */
export function toArrayLength(value: unknown): number {
	const number = Number(value);
	if (!Number.isInteger(number) || number < 0 || number >= 4_294_967_296) throw new RangeError("Invalid array length");
	return number;
}

/** The integer part of an argument as ToIntegerOrInfinity defines it. */
export function toIntegerOrInfinity(value: unknown): number {
	const number = Number(value);
	if (Number.isNaN(number) || number === 0) return 0;
	return Number.isFinite(number) ? Math.trunc(number) : number;
}

/** A relative index (negative counts from the end) clamped into `0..length`. */
export function clampIndex(value: number, length: number): number {
	if (value === Number.NEGATIVE_INFINITY) return 0;
	if (value < 0) return Math.max(length + value, 0);
	return Math.min(value, length);
}
