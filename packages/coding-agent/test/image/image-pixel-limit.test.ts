import { afterEach, describe, expect, it, vi } from "vitest";
import {
	MAX_DECODED_IMAGE_PIXELS,
	oversizedImageDimensions,
	probeImageDimensions,
} from "../../src/image/decode-limit.ts";
import { convertImageBytesToPng } from "../../src/image/image-convert.ts";
import { processImage } from "../../src/image/image-process.ts";
import { loadPhoton } from "../../src/image/photon.ts";
import { resizeImageInProcess } from "../../src/image/resize/image-resize-core.ts";
import { normalizeToolResultImages } from "../../src/image/tool-result-images.ts";

/** A PNG signature and IHDR chunk declaring `width` x `height`, with no pixel data: a decompression-bomb header. */
function pngHeader(width: number, height: number): Buffer {
	const buffer = Buffer.alloc(33);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
	buffer.writeUInt32BE(13, 8);
	buffer.write("IHDR", 12, "ascii");
	buffer.writeUInt32BE(width, 16);
	buffer.writeUInt32BE(height, 20);
	buffer[24] = 8;
	buffer[25] = 6;
	return buffer;
}

/** A BMP header declaring `width` x `height` (BITMAPINFOHEADER, 24 bpp, no pixel data). */
function bmpHeader(width: number, height: number): Buffer {
	const buffer = Buffer.alloc(54);
	buffer.write("BM", 0, "ascii");
	buffer.writeUInt32LE(54, 10);
	buffer.writeUInt32LE(40, 14);
	buffer.writeInt32LE(width, 18);
	buffer.writeInt32LE(height, 22);
	buffer.writeUInt16LE(1, 26);
	buffer.writeUInt16LE(24, 28);
	return buffer;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("decode pixel limit", () => {
	it("refuses an image whose header exceeds the pixel limit before decoding it", async () => {
		const result = await processImage(pngHeader(30_000, 30_000), "image/png");
		expect(result).toEqual({
			ok: false,
			reason: "pixel-limit",
			message: "[Image omitted: 30000x30000 exceeds the 100,000,000 pixel decode limit.]",
		});
	});

	it("does not apply the limit to an image at the limit", async () => {
		const side = Math.floor(Math.sqrt(MAX_DECODED_IMAGE_PIXELS));
		const result = await processImage(pngHeader(side, side), "image/png", { autoResizeImages: false });
		expect(result.ok).toBe(true);
	});

	it("replaces a bomb returned by a tool with a text note instead of passing it on", async () => {
		const data = pngHeader(40_000, 40_000).toString("base64");
		const out = await normalizeToolResultImages([
			{ type: "text", text: "screenshot" },
			{ type: "image", data, mimeType: "image/png" },
		]);
		expect(out).toEqual([
			{ type: "text", text: "screenshot" },
			{ type: "text", text: "[Image omitted: 40000x40000 exceeds the 100,000,000 pixel decode limit.]" },
		]);
	});
});

// F22-002: the limit read the header by the declared mime type only, and never looked at BMP, which photon decodes.
describe("decode pixel limit cannot be dodged", () => {
	it("reads the format from the bytes, not from the declared mime type", async () => {
		const bomb = pngHeader(30_000, 30_000);
		for (const declared of ["image/jpeg", "application/octet-stream", "image/webp"]) {
			const result = await processImage(bomb, declared);
			expect(result.ok, declared).toBe(false);
			if (!result.ok) expect(result.reason, declared).toBe("pixel-limit");
		}
	});

	it("falls back to the declared type for bytes that are not a recognized signature", () => {
		expect(probeImageDimensions(new Uint8Array([1, 2, 3, 4]), "image/png")).toBeNull();
		expect(probeImageDimensions(new Uint8Array([1, 2, 3, 4]))).toBeNull();
	});

	it("refuses a BMP bomb and reads top-down and OS/2 headers", async () => {
		expect(oversizedImageDimensions(bmpHeader(30_000, 30_000))).toEqual({ widthPx: 30_000, heightPx: 30_000 });
		expect(oversizedImageDimensions(bmpHeader(30_000, -30_000))).toEqual({ widthPx: 30_000, heightPx: 30_000 });
		expect(oversizedImageDimensions(bmpHeader(100, 100))).toBeUndefined();
		const os2 = Buffer.alloc(26);
		os2.write("BM", 0, "ascii");
		os2.writeUInt32LE(26, 10);
		os2.writeUInt32LE(12, 14);
		os2.writeUInt16LE(60_000, 18);
		os2.writeUInt16LE(60_000, 20);
		os2.writeUInt16LE(1, 22);
		os2.writeUInt16LE(24, 24);
		expect(oversizedImageDimensions(os2)).toEqual({ widthPx: 60_000, heightPx: 60_000 });
		const result = await processImage(bmpHeader(30_000, 30_000), "image/bmp");
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe("pixel-limit");
	});

	it("never hands a bomb to the photon decoder through the conversion and resize entries", async () => {
		const photon = await loadPhoton();
		if (!photon) throw new Error("photon is a dependency of this package");
		const decode = vi.spyOn(photon.PhotonImage, "new_from_byteslice");

		expect(await convertImageBytesToPng(bmpHeader(30_000, 30_000))).toBeNull();
		expect(await convertImageBytesToPng(pngHeader(30_000, 30_000))).toBeNull();
		expect(await resizeImageInProcess(bmpHeader(30_000, 30_000), "image/bmp")).toBeNull();
		expect(await resizeImageInProcess(pngHeader(30_000, 30_000), "image/png")).toBeNull();

		expect(decode).not.toHaveBeenCalled();
	});
});
