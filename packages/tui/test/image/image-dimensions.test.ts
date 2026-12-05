import assert from "node:assert";
import { describe, it } from "node:test";
import {
	calculateImageRows,
	getGifDimensions,
	getImageDimensions,
	getJpegDimensions,
	getPngDimensions,
	getWebpDimensions,
} from "../../src/image/terminal-image.ts";

const b64 = (...parts: (number[] | string)[]): string =>
	Buffer.concat(
		parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part))),
	).toString("base64");
const u16be = (n: number): number[] => [n >> 8, n & 0xff];
const u16le = (n: number): number[] => [n & 0xff, n >> 8];
const u32be = (n: number): number[] => [...u16be(n >>> 16), ...u16be(n & 0xffff)];

const SOI = [0xff, 0xd8];
/** Frame header: marker, length 17, precision 8, height, width (the components are cut; only the size is read). */
const sof = (marker: number, height: number, width: number): number[] => [
	0xff,
	marker,
	...u16be(17),
	8,
	...u16be(height),
	...u16be(width),
];
const segment = (marker: number): number[] => [0xff, marker, ...u16be(4), 0, 0];

// U09F-007: only SOF0-2 were read, and fill bytes or standalone markers derailed the scan. The coding-agent image
// pipeline refuses decompression bombs by these dimensions, so a null here skips that guard.
describe("getJpegDimensions", () => {
	it("reads every start-of-frame marker", () => {
		for (const marker of [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]) {
			assert.deepStrictEqual(
				getJpegDimensions(b64(SOI, sof(marker, 600, 800))),
				{ widthPx: 800, heightPx: 600 },
				`${marker}`,
			);
		}
	});

	it("skips DHT, JPG and DAC segments, which share the SOF marker range", () => {
		for (const marker of [0xc4, 0xc8, 0xcc]) {
			assert.deepStrictEqual(getJpegDimensions(b64(SOI, segment(marker), sof(0xc0, 6, 8))), {
				widthPx: 8,
				heightPx: 6,
			});
		}
	});

	it("skips fill bytes and standalone markers before the frame header", () => {
		assert.deepStrictEqual(getJpegDimensions(b64(SOI, [0xff, 0xff, 0xff], sof(0xc0, 30000, 30000).slice(1))), {
			widthPx: 30000,
			heightPx: 30000,
		});
		assert.deepStrictEqual(getJpegDimensions(b64(SOI, [0xff, 0x01, 0xff, 0xd0], sof(0xc2, 6, 8))), {
			widthPx: 8,
			heightPx: 6,
		});
	});

	it("reads a frame header that ends the buffer and refuses a truncated one", () => {
		assert.deepStrictEqual(getJpegDimensions(b64(SOI, sof(0xc0, 10, 20))), { widthPx: 20, heightPx: 10 });
		assert.strictEqual(getJpegDimensions(b64(SOI, sof(0xc0, 10, 20).slice(0, 8))), null);
		assert.strictEqual(getJpegDimensions(b64([0xff, 0xd9])), null);
	});
});

// U09F-006: PNG and WebP accepted any bytes after a partial signature and read garbage as the size.
describe("getPngDimensions", () => {
	const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

	it("reads the IHDR size after the full signature", () => {
		assert.deepStrictEqual(getPngDimensions(b64(signature, u32be(13), "IHDR", u32be(40), u32be(10))), {
			widthPx: 40,
			heightPx: 10,
		});
	});

	it("refuses a broken signature or a first chunk other than IHDR", () => {
		assert.strictEqual(
			getPngDimensions(b64(signature.slice(0, 4), "XXXX", u32be(13), "IHDR", u32be(40), u32be(10))),
			null,
		);
		assert.strictEqual(getPngDimensions(b64(signature, u32be(13), "tEXt", u32be(40), u32be(10))), null);
	});
});

describe("getWebpDimensions", () => {
	const header = (chunk: string, body: number[]): string =>
		b64("RIFF", u16le(0), u16le(0), "WEBP", chunk, [0, 0, 0, 0], body);

	it("reads lossy VP8 after its start code", () => {
		assert.deepStrictEqual(
			getWebpDimensions(header("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...u16le(320), ...u16le(240)])),
			{
				widthPx: 320,
				heightPx: 240,
			},
		);
		assert.strictEqual(getWebpDimensions(header("VP8 ", [0, 0, 0, 0, 0, 0, ...u16le(320), ...u16le(240)])), null);
	});

	it("reads lossless VP8L after its signature byte", () => {
		// 14-bit width - 1, then 14-bit height - 1: 100 x 50.
		const bits = 99 | (49 << 14);
		const body = [bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, bits >>> 24, 0, 0, 0, 0, 0];
		assert.deepStrictEqual(getWebpDimensions(header("VP8L", [0x2f, ...body])), { widthPx: 100, heightPx: 50 });
		assert.strictEqual(getWebpDimensions(header("VP8L", [0x00, ...body])), null);
	});

	it("reads extended VP8X canvas size and refuses other chunks", () => {
		// 24-bit little-endian width - 1 and height - 1: 499 (0x1f3) and 299 (0x12b).
		const canvas = [0, 0, 0, 0, 0xf3, 0x01, 0x00, 0x2b, 0x01, 0x00];
		assert.deepStrictEqual(getWebpDimensions(header("VP8X", canvas)), { widthPx: 500, heightPx: 300 });
		assert.strictEqual(getWebpDimensions(header("ALPH", canvas)), null);
		assert.strictEqual(
			getWebpDimensions(b64("RIFX", u16le(0), u16le(0), "WEBP", "VP8X", [0, 0, 0, 0], canvas)),
			null,
		);
	});

	it("dispatches by MIME type", () => {
		assert.deepStrictEqual(getImageDimensions(b64(SOI, sof(0xc9, 6, 8)), "image/jpeg"), { widthPx: 8, heightPx: 6 });
		assert.strictEqual(getImageDimensions(b64(SOI, sof(0xc0, 6, 8)), "image/bmp"), null);
	});
});

describe("getGifDimensions", () => {
	it("reads the logical screen size of GIF87a and GIF89a", () => {
		assert.deepStrictEqual(getGifDimensions(b64("GIF89a", u16le(640), u16le(480))), { widthPx: 640, heightPx: 480 });
		assert.deepStrictEqual(getImageDimensions(b64("GIF87a", u16le(3), u16le(2)), "image/gif"), {
			widthPx: 3,
			heightPx: 2,
		});
		assert.strictEqual(getGifDimensions(b64("GIF90a", u16le(640), u16le(480))), null);
	});
});

describe("short or empty input", () => {
	it("returns null instead of reading past the end", () => {
		for (const read of [getPngDimensions, getJpegDimensions, getGifDimensions, getWebpDimensions]) {
			assert.strictEqual(read(""), null);
			assert.strictEqual(read(b64([0xff])), null);
		}
	});
});

describe("calculateImageRows", () => {
	it("scales the height to the target width in cells", () => {
		// 90 px wide at 10 cells of 9 px keeps scale 1: 36 px tall is 2 rows of 18 px.
		assert.strictEqual(calculateImageRows({ widthPx: 90, heightPx: 36 }, 10), 2);
		assert.strictEqual(calculateImageRows({ widthPx: 90, heightPx: 36 }, 10, { widthPx: 9, heightPx: 9 }), 4);
	});
});
