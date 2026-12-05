// The image processors Durable's image tests run against, each through its Node entry: Photon and nycode-images.
import { createNodePhotonImages } from "@nycode/durable/images/node";
import { createNodeNycodeImages } from "@nycode/durable/images/nycode-images/node";
import type { ImageProcessor } from "../../src/tools/image-input/image-processor.ts";

/** A processor's Node entry, by its name in test titles. */
export type ProcessorEntry = {
	readonly name: string;
	create(options?: { readonly worker?: boolean; readonly idleMs?: number }): Promise<ImageProcessor>;
};

export const PROCESSORS: readonly ProcessorEntry[] = [
	{ name: "Photon", create: createNodePhotonImages },
	{ name: "nycode-images", create: createNodeNycodeImages },
];
