import { getImageDimensions, type ImageDimensions } from "@nycode/tui";
import { baseMimeType, detectSupportedImageMimeType } from "../fs/mime.ts";

// Decoding takes width * height * 4 bytes of WebAssembly memory: 100M pixels is 400 MB, above any real
// photo (a 48 MP camera frame is 48M) and far below a crafted 30000x30000 decompression bomb (3.6 GB).
export const MAX_DECODED_IMAGE_PIXELS = 100_000_000;
// Header bytes scanned for dimensions; JPEG frame headers can follow a large EXIF thumbnail.
const DIMENSION_PROBE_BYTES = 256 * 1024 - 1;

/** Width and height of a BMP, from its BITMAPCOREHEADER (12 bytes) or BITMAPINFOHEADER and later (>= 40 bytes). */
function bmpDimensions(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.byteLength < 26) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const dibHeaderSize = view.getUint32(14, true);
	if (dibHeaderSize === 12) return { widthPx: view.getUint16(18, true), heightPx: view.getUint16(20, true) };
	if (dibHeaderSize < 40) return null;
	// A negative height means a top-down bitmap.
	return { widthPx: Math.abs(view.getInt32(18, true)), heightPx: Math.abs(view.getInt32(22, true)) };
}

/**
 * Width and height from the image header, when it is found in the probed prefix. The format comes from the bytes
 * themselves: the declared `mimeType` is a claim of the sender and only decides when the bytes are not a format
 * this module recognizes (an animated PNG, for one).
 */
export function probeImageDimensions(bytes: Uint8Array, declaredMimeType?: string): ImageDimensions | null {
	const prefix = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, DIMENSION_PROBE_BYTES));
	const format = detectSupportedImageMimeType(prefix) ?? (declaredMimeType ? declaredFormat(declaredMimeType) : null);
	if (format === "image/bmp") return bmpDimensions(prefix);
	// PNG, JPEG, GIF and WebP headers are read by the TUI; other formats give null.
	return format === null ? null : getImageDimensions(prefix.toString("base64"), format);
}

function declaredFormat(mimeType: string): string {
	const base = baseMimeType(mimeType);
	return base === "image/jpg" ? "image/jpeg" : base;
}

/** The declared dimensions of `bytes` when they exceed `MAX_DECODED_IMAGE_PIXELS`: such an image is never decoded. */
export function oversizedImageDimensions(bytes: Uint8Array, declaredMimeType?: string): ImageDimensions | undefined {
	const dimensions = probeImageDimensions(bytes, declaredMimeType);
	return dimensions !== null && dimensions.widthPx * dimensions.heightPx > MAX_DECODED_IMAGE_PIXELS
		? dimensions
		: undefined;
}
