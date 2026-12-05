import { openAICompletionsApi } from "../../api/openai/openai-completions.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import { createProvider, type Provider } from "../../models/models.ts";
import { TOGETHER_MODELS } from "../models/open-model-hosts/together.models.ts";

export function togetherProvider(): Provider<"openai-completions"> {
	return createProvider({
		id: "together",
		name: "Together",
		baseUrl: "https://api.together.ai/v1",
		auth: { apiKey: envApiKeyAuth("Together API key", ["TOGETHER_API_KEY"]) },
		models: Object.values(TOGETHER_MODELS),
		api: openAICompletionsApi(),
	});
}
