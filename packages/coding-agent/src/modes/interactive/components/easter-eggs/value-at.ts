// Reads an index the easter eggs bound by construction (bitmaps and grids of fixed size, buffers sized from the
// screen, face ids, the 3x3 rotation, the braille tables): a miss is an internal error, never data.

export function valueAt<T>(values: ArrayLike<T>, index: number): T {
	const value = values[index];
	if (value === undefined) throw new Error(`Internal error: no value at index ${index}`);
	return value;
}
