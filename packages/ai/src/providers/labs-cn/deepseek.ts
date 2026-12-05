import { openAICompletionsApi } from "../../api/openai/openai-completions.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import { createProvider, type Provider } from "../../models/models.ts";
import { DEEPSEEK_MODELS } from "../models/labs-cn/deepseek.models.ts";

export function deepseekProvider(): Provider<"openai-completions"> {
	return createProvider({
		id: "deepseek",
		name: "DeepSeek",
		baseUrl: "https://api.deepseek.com",
		auth: { apiKey: envApiKeyAuth("DeepSeek API key", ["DEEPSEEK_API_KEY"]) },
		models: Object.values(DEEPSEEK_MODELS),
		api: openAICompletionsApi(),
	});
}
