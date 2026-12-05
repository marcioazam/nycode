// `@nycode/durable/images/nycode-images/cloudflare`. Wrangler's default `CompiledWasm` rule turns this import
// into a `WebAssembly.Module`; Workers cannot compile WebAssembly from bytes at runtime. Other bundlers do not support
// it: use `createNycodeImages()` there.
import nycodeImagesWasm from "@earendil-works/pi-images/pi-images.wasm";
import type { ImageProcessor } from "../../tools/image-input/image-processor.ts";
import { createNycodeImages } from "./index.ts";

/**
 * `createNycodeImages()` for Cloudflare Workers and Durable Objects, built with Wrangler. The instance goes at the next
 * macrotask after the last image (`idleMs: 0`): Durable arms no timer that only frees memory in Workers, where a
 * pending one keeps a Durable Object from hibernating; a 0 ms timer fires at once.
 */
export function createCloudflareNycodeImages(): ImageProcessor {
	return createNycodeImages(nycodeImagesWasm, { idleMs: 0 });
}
