import type { ProviderImages } from "../../types/request-options.ts";

export const nycodeImageApi = (): ProviderImages => ({
	generateImages: async (model, context, options) =>
		(await import("./nycode-image.ts")).generateImages(model, context, options),
});
