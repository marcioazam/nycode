import { describe, expect, it } from "vitest";
import { applyExifOrientation } from "../../src/image/exif-orientation.ts";
import { loadPhoton } from "../../src/image/photon.ts";
import { resizeImageInProcess } from "../../src/image/resize/image-resize-core.ts";

// Valid 1x1 WebP image (42 bytes)
const TINY_WEBP_BASE64 = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";

function appendWebpChunk(webp: Buffer, fourcc: string, sizeU32: number, payload: Buffer = Buffer.alloc(0)): Buffer {
	const header = Buffer.alloc(8);
	header.write(fourcc, 0, 4, "ascii");
	header.writeUInt32LE(sizeU32 >>> 0, 4);
	return Buffer.concat([webp, header, payload]);
}

describe("exif-orientation WebP parsing", () => {
	it("terminates cleanly on a WebP with a malformed negative-signed-int32 trailing chunk size", async () => {
		const validWebp = Buffer.from(TINY_WEBP_BASE64, "base64");
		// 0xfffffff8 is -8 as signed int32, causing dataStart + chunkSize + (chunkSize % 2) === offset
		const crafted = appendWebpChunk(validWebp, "AAAA", 0xfffffff8);

		const result = await resizeImageInProcess(crafted, "image/webp");
		expect(result).not.toBeNull();
		expect(result?.width).toBe(1);
		expect(result?.height).toBe(1);
	}, 3000);

	it("terminates cleanly on WebP chunks with high-bit or out-of-bounds sizes", async () => {
		const photon = await loadPhoton();
		expect(photon).not.toBeNull();
		const validWebp = Buffer.from(TINY_WEBP_BASE64, "base64");

		const cases = [
			appendWebpChunk(validWebp, "AAAA", 0xfffffff8),
			appendWebpChunk(validWebp, "BBBB", 0xffffffff),
			appendWebpChunk(validWebp, "CCCC", 0x80000000),
			appendWebpChunk(validWebp, "DDDD", 0x7fffffff),
		];

		for (const crafted of cases) {
			const rawImage = photon!.PhotonImage.new_from_byteslice(validWebp);
			try {
				const oriented = applyExifOrientation(photon!, rawImage, crafted);
				expect(oriented).toBe(rawImage);
			} finally {
				rawImage.free();
			}
		}
	}, 3000);

	it("still applies valid EXIF orientation in a WebP file", async () => {
		const photon = await loadPhoton();
		expect(photon).not.toBeNull();
		// 2x1 raw RGBA image so orientation 6 (90 deg rotation) visibly swaps width and height
		const pixels = new Uint8Array(2 * 1 * 4);
		const rawImage = new photon!.PhotonImage(pixels, 2, 1);

		const exifPayload = Buffer.concat([
			Buffer.from("Exif\0\0"),
			Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex"),
		]);
		const webpWithExif = appendWebpChunk(
			Buffer.from(TINY_WEBP_BASE64, "base64"),
			"EXIF",
			exifPayload.length,
			exifPayload,
		);

		let oriented = rawImage;
		try {
			oriented = applyExifOrientation(photon!, rawImage, webpWithExif);
			expect(oriented.get_width()).toBe(1);
			expect(oriented.get_height()).toBe(2);
		} finally {
			if (oriented !== rawImage) oriented.free();
			rawImage.free();
		}
	}, 3000);
});
