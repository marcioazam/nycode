import { anthropicMessagesApi } from "../../api/anthropic/anthropic-messages.lazy.ts";
import { googleGenerativeAIApi } from "../../api/google/google-generative-ai.lazy.ts";
import { openAICompletionsApi } from "../../api/openai/openai-completions.lazy.ts";
import { openAIResponsesApi } from "../../api/openai/openai-responses.lazy.ts";
import { typesafeSystemOneApi } from "../../api/system-one/typesafe-system-one.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import { createProvider, type Provider } from "../../models/models.ts";
import { OPENCODE_CLASSIFIER_MODELS, OPENCODE_MODELS } from "../models/gateways/opencode.models.ts";
import { withOpenCodeSessionHeader } from "./opencode-headers.ts";

type OpenCodeApi = "anthropic-messages" | "google-generative-ai" | "openai-completions" | "openai-responses";

export function opencodeProvider(): Provider<OpenCodeApi> {
	return createProvider<OpenCodeApi>({
		id: "opencode",
		name: "OpenCode Zen",
		auth: { apiKey: envApiKeyAuth("OpenCode API key", ["OPENCODE_API_KEY"]) },
		models: [...Object.values(OPENCODE_MODELS), ...Object.values(OPENCODE_CLASSIFIER_MODELS)],
		api: {
			"anthropic-messages": withOpenCodeSessionHeader(anthropicMessagesApi()),
			"google-generative-ai": withOpenCodeSessionHeader(googleGenerativeAIApi()),
			"openai-completions": withOpenCodeSessionHeader(openAICompletionsApi()),
			"openai-responses": withOpenCodeSessionHeader(openAIResponsesApi()),
		},
		// OpenCode Zen serves TypeSafe's System One protocol at /inference/systemone/v1/systemone.
		classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
	});
}
