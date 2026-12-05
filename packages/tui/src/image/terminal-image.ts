// Public entry point for terminal images: capabilities, Kitty and iTerm2 encoding, dimensions and text fallback.

export {
	calculateImageCellSize,
	calculateImageRows,
	getGifDimensions,
	getImageDimensions,
	getJpegDimensions,
	getPngDimensions,
	getWebpDimensions,
	type ImageCellSize,
	type ImageDimensions,
} from "./image-dimensions.ts";
export { hyperlink, imageFallback, isSafeHyperlinkTarget } from "./image-fallback.ts";
export {
	allocateImageId,
	deleteAllKittyImages,
	deleteAllKittyPlacements,
	deleteKittyImage,
	encodeITerm2,
	encodeKitty,
	getImageLineExtent,
	type ImageLineExtent,
	type ImageRenderOptions,
	isImageLine,
	renderImage,
	stripImageSequences,
} from "./image-protocols.ts";
export {
	cropKittyImageLine,
	getKittyImageMetadata,
	getKittyImagePlacement,
	getKittyImagePlacementRows,
	getMaxKittyImageRows,
	type KittyImageMetadata,
	type KittyImagePlacement,
	registerKittyImageMetadata,
} from "./kitty-image-metadata.ts";
export {
	type CellDimensions,
	detectCapabilities,
	getCapabilities,
	getCellDimensions,
	getTerminalColorMode,
	type ImageProtocol,
	resetCapabilitiesCache,
	setCapabilities,
	setCapabilityOverrides,
	setCellDimensions,
	type TerminalCapabilities,
} from "./terminal-capabilities.ts";
