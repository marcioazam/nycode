// Deterministic hash of an integer to [0, 1): the 3D easter eggs' only source of randomness, so every frame of
// a cycle is reproducible.

export function hash(value: number): number {
	let x = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
	x ^= x >>> 13;
	x = Math.imul(x, 0xc2b2ae35);
	x ^= x >>> 16;
	return (x >>> 0) / 0x100000000;
}
