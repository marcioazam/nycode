// RGB colors of the 3D easter eggs: mixing, lightness and conversion from theme colors.

import { type Color, colorToRgb } from "@nycode/tui";

export type Rgb = readonly [number, number, number];

export function mix(a: Rgb, b: Rgb, amount: number): Rgb {
	return [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount];
}

/** Whether a background is light, by relative luminance. */
export function isLight([r, g, b]: Rgb): boolean {
	return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
}

export function toRgb(color: Color): Rgb {
	const { r, g, b } = colorToRgb(color);
	return [r, g, b];
}
