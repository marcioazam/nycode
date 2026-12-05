import {
	deleteAllKittyImages,
	deleteAllKittyPlacements,
	deleteKittyImage,
	getKittyImagePlacement,
	getKittyImagePlacementRows,
	type ImageProtocol,
	isImageLine,
} from "../image/terminal-image.ts";

export const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
export const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
const MAX_CACHED_OFFSCREEN_KITTY_IMAGES = 16;
const MAX_CACHED_OFFSCREEN_KITTY_TRANSMISSION_BYTES = 32 * 1024 * 1024;
const MAX_CACHED_OFFSCREEN_KITTY_DECODED_BYTES = 64 * 1024 * 1024;

interface CachedKittyImage {
	transmissionGeneration: number;
	transmissionBytes: number;
	estimatedDecodedBytes: number;
}

/**
 * Kitty images uploaded to the terminal, in least recently shown order. A visible image whose upload is current is
 * re-placed without sending its data again; off-screen uploads are evicted past a count and byte budget.
 */
export class KittyImageCache {
	private readonly uploaded = new Map<number, CachedKittyImage>();

	get size(): number {
		return this.uploaded.size;
	}

	clear(): void {
		this.uploaded.clear();
	}

	/** Replaces cached uploads with placement-only lines and returns the deletions of evicted images. */
	prepare(screen: readonly string[]): { lines: string[]; evictedImageDeletion: string } {
		const visibleImageIds = new Set<number>();
		const lines = screen.map((line) => {
			const placement = getKittyImagePlacement(line);
			if (!placement) return line;
			visibleImageIds.add(placement.imageId);

			const cachedImage = this.uploaded.get(placement.imageId);
			if (cachedImage) this.uploaded.delete(placement.imageId);
			this.uploaded.set(placement.imageId, {
				transmissionGeneration: placement.transmissionGeneration,
				transmissionBytes: placement.transmissionBytes,
				estimatedDecodedBytes: placement.estimatedDecodedBytes,
			});

			return cachedImage?.transmissionGeneration === placement.transmissionGeneration
				? placement.replacementLine
				: line;
		});

		let offscreenCount = 0;
		let offscreenTransmissionBytes = 0;
		let offscreenDecodedBytes = 0;
		for (const [imageId, cachedImage] of this.uploaded) {
			if (visibleImageIds.has(imageId)) continue;
			offscreenCount += 1;
			offscreenTransmissionBytes += cachedImage.transmissionBytes;
			offscreenDecodedBytes += cachedImage.estimatedDecodedBytes;
		}

		let evictedImageDeletion = "";
		for (const [imageId, cachedImage] of this.uploaded) {
			if (
				offscreenCount <= MAX_CACHED_OFFSCREEN_KITTY_IMAGES &&
				offscreenTransmissionBytes <= MAX_CACHED_OFFSCREEN_KITTY_TRANSMISSION_BYTES &&
				offscreenDecodedBytes <= MAX_CACHED_OFFSCREEN_KITTY_DECODED_BYTES
			) {
				break;
			}
			if (visibleImageIds.has(imageId)) continue;
			evictedImageDeletion += deleteKittyImage(imageId);
			this.uploaded.delete(imageId);
			offscreenCount -= 1;
			offscreenTransmissionBytes -= cachedImage.transmissionBytes;
			offscreenDecodedBytes -= cachedImage.estimatedDecodedBytes;
		}
		return { lines, evictedImageDeletion };
	}
}

export interface AltScreenFrame {
	screen: readonly string[];
	previousScreen: readonly string[];
	height: number;
	fullRedraw: boolean;
	imageProtocol: ImageProtocol;
	kittyImages: KittyImageCache;
}

/** The deletion of every image the protocol keeps outside the cells ("" when none). */
export function deleteProtocolImages(imageProtocol: ImageProtocol): string {
	return imageProtocol === "kitty" ? deleteAllKittyImages() : "";
}

/** Whether a changed row moves an image anchor, or (Kitty) writes into cells an image covers. */
function imagesNeedRedraw(frame: AltScreenFrame): boolean {
	const { screen, previousScreen } = frame;
	const changedRows = screen.map((line, row) => line !== previousScreen[row]);
	const anchorsMoved = screen.some(
		(line, row) => changedRows[row] && (isImageLine(line) || isImageLine(previousScreen[row] ?? "")),
	);
	if (anchorsMoved) return true;
	if (frame.imageProtocol !== "kitty" || !changedRows.some(Boolean)) return false;
	return screen.some((line, row) => {
		const placementRows = getKittyImagePlacementRows(line);
		if (placementRows === undefined) return false;
		for (let coveredRow = row; coveredRow < row + placementRows; coveredRow++) {
			if (changedRows[coveredRow]) return true;
		}
		return false;
	});
}

/** The terminal output that turns the previous frame into this one, without the synchronized-output wrapper. */
export function renderFrameUpdate(frame: AltScreenFrame): string {
	const { screen, previousScreen, height, fullRedraw, imageProtocol, kittyImages } = frame;
	const imagesChanged = imagesNeedRedraw(frame);
	const redrawImages = fullRedraw || imagesChanged;
	const hadUploadedKittyImages = kittyImages.size > 0;
	const prepared: { lines: readonly string[]; evictedImageDeletion: string } =
		redrawImages && imageProtocol === "kitty"
			? kittyImages.prepare(screen)
			: { lines: screen, evictedImageDeletion: "" };

	let buffer = "";
	if (fullRedraw) {
		if (imageProtocol === "kitty" && hadUploadedKittyImages) {
			// Kitty frees image data without placements on ED 2, which would break placement-only reuse.
			// Every row is cleared with EL 2 below, so keep the uploads and skip the screen clear.
			buffer += deleteAllKittyPlacements();
		} else {
			buffer += `${deleteProtocolImages(imageProtocol)}\x1b[2J`;
		}
	} else if (imagesChanged) {
		if (imageProtocol === "iterm2") buffer += "\x1b[2J";
		else if (imageProtocol === "kitty") buffer += deleteAllKittyPlacements();
	}
	buffer += prepared.evictedImageDeletion;

	const rowChanged = (row: number): boolean => redrawImages || screen[row] !== previousScreen[row];
	// Some terminals store Kitty images in the cells they cover (WezTerm, xterm.js's image addon in Orca),
	// so clearing or writing a covered row erases that part of the image. Draw placements after every clear
	// and text write so nothing later intersects them. Terminals that keep images on a separate layer
	// (Kitty, Ghostty) render the same result; text-only frames keep the interleaved output.
	if (redrawImages && imageProtocol === "kitty" && screen.some(isImageLine)) {
		for (let row = 0; row < height; row++) {
			if (rowChanged(row)) buffer += `\x1b[${row + 1};1H\x1b[2K`;
		}
		for (const images of [false, true]) {
			for (let row = 0; row < height; row++) {
				const line = prepared.lines[row] ?? "";
				if (rowChanged(row) && isImageLine(line) === images) buffer += `\x1b[${row + 1};1H${line}`;
			}
		}
		return buffer;
	}
	for (let row = 0; row < height; row++) {
		if (rowChanged(row)) buffer += `\x1b[${row + 1};1H\x1b[2K${prepared.lines[row] ?? ""}`;
	}
	return buffer;
}
