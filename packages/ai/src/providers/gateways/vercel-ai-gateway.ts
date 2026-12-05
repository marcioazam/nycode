import { anthropicMessagesApi } from "../../api/anthropic/anthropic-messages.lazy.ts";
import { typesafeSystemOneApi } from "../../api/system-one/typesafe-system-one.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import { createProvider, type Provider } from "../../models/models.ts";
import {
	VERCEL_AI_GATEWAY_CLASSIFIER_MODELS,
	VERCEL_AI_GATEWAY_MODELS,
} from "../models/gateways/vercel-ai-gateway.models.ts";

export function vercelAIGatewayProvider(): Provider<"anthropic-messages"> {
	return createProvider<"anthropic-messages">({
		id: "vercel-ai-gateway",
		name: "Vercel AI Gateway",
		baseUrl: "https://ai-gateway.vercel.sh",
		auth: { apiKey: envApiKeyAuth("Vercel AI Gateway API key", ["AI_GATEWAY_API_KEY"]) },
		models: [...Object.values(VERCEL_AI_GATEWAY_MODELS), ...Object.values(VERCEL_AI_GATEWAY_CLASSIFIER_MODELS)],
		api: anthropicMessagesApi(),
		// AI Gateway serves TypeSafe's System One protocol at /typesafe/v1/systemone.
		classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
	});
}
