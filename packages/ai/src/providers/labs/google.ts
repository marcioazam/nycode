import { googleGenerativeAIApi } from "../../api/google/google-generative-ai.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import { createProvider, type Provider } from "../../models/models.ts";
import { GOOGLE_MODELS } from "../models/labs/google.models.ts";

export function googleProvider(): Provider<"google-generative-ai"> {
	return createProvider({
		id: "google",
		name: "Google",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		auth: { apiKey: envApiKeyAuth("Gemini API key", ["GEMINI_API_KEY"]) },
		models: Object.values(GOOGLE_MODELS),
		api: googleGenerativeAIApi(),
	});
}
