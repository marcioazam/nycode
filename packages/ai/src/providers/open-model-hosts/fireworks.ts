import { anthropicMessagesApi } from "../../api/anthropic/anthropic-messages.lazy.ts";
import { openAICompletionsApi } from "../../api/openai/openai-completions.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import { createProvider, type Provider } from "../../models/models.ts";
import { FIREWORKS_MODELS } from "../models/open-model-hosts/fireworks.models.ts";

export function fireworksProvider(): Provider<"anthropic-messages" | "openai-completions"> {
	return createProvider({
		id: "fireworks",
		name: "Fireworks",
		baseUrl: "https://api.fireworks.ai/inference",
		auth: { apiKey: envApiKeyAuth("Fireworks API key", ["FIREWORKS_API_KEY"]) },
		models: Object.values(FIREWORKS_MODELS),
		api: {
			"anthropic-messages": anthropicMessagesApi(),
			"openai-completions": openAICompletionsApi(),
		},
	});
}
