import type { ProviderImages } from "../../types/request-options.ts";

export const openrouterChatImagesApi = (): ProviderImages => ({
	generateImages: async (model, context, options) =>
		(await import("./openrouter-chat-images.ts")).generateImages(model, context, options),
});
