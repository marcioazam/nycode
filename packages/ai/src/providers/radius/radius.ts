import { nycodeDecisionApi } from "../../api/nycode/nycode-decision.lazy.ts";
import { nycodeImageApi } from "../../api/nycode/nycode-image.lazy.ts";
import { nycodeMessagesApi } from "../../api/nycode/nycode-messages.lazy.ts";
import { envApiKeyAuth, lazyOAuth } from "../../auth/helpers.ts";
import { loadRadiusOAuth } from "../../auth/oauth/load.ts";
import type { Provider } from "../../models/models.ts";
import type { ClassifierModel, ImageModel, Model } from "../../types/model-types.ts";
import { isModelType } from "../../utils/model-operations.ts";
import {
	getRadiusAllModelsFromConfig,
	getRadiusModels,
	loadRadiusGatewayConfig,
	normalizeRadiusGatewayUrl,
} from "./radius-config.ts";

export interface RadiusProviderOptions {
	id?: string;
	name?: string;
	/** Gateway origin. There is no default gateway. */
	gateway: string;
}

type RadiusModel = Model<"nycode-messages"> | ClassifierModel<"nycode-decision"> | ImageModel<"nycode-image">;

/** Radius gateway provider with a persisted catalog, refreshed from the gateway. */
export function radiusProvider(options: RadiusProviderOptions): Provider<"nycode-messages"> {
	const id = options.id ?? "radius";
	const name = options.name ?? "Radius";
	const gateway = normalizeRadiusGatewayUrl(options.gateway);
	// Gateway catalog for this account (Radius org owners can disable models). Empty until one is restored or fetched.
	let dynamicModels: RadiusModel[] | undefined;
	const streams = nycodeMessagesApi();
	const classifiers = nycodeDecisionApi();
	const images = nycodeImageApi();

	return {
		id,
		name,
		auth: {
			apiKey: envApiKeyAuth("Radius API key", ["RADIUS_API_KEY"]),
			oauth: lazyOAuth({ name, load: () => loadRadiusOAuth({ name, gateway }) }),
		},
		getModels: () =>
			(dynamicModels ?? []).filter((model): model is Model<"nycode-messages"> => isModelType(model, "chat")),
		getAllModels: () => dynamicModels ?? [],
		refreshModels: async (context) => {
			const stored = context.stored;
			if (stored) {
				const restored = stored.models.filter(
					(model): model is RadiusModel =>
						model.provider === id &&
						(isModelType(model, "chat") || isModelType(model, "classifier") || isModelType(model, "image")),
				);
				if (
					!(await context.publish({
						update: () => {
							dynamicModels = restored;
						},
					}))
				) {
					return;
				}
			}

			// Import catalogs cached by the pre-ModelsStore Radius implementation.
			if (!stored && context.credential?.type === "oauth") {
				const legacy = getRadiusModels(id, context.credential);
				if (legacy.length > 0) {
					if (
						!(await context.publish({
							persist: { models: legacy, checkedAt: Date.now() },
							update: () => {
								dynamicModels = legacy;
							},
						}))
					) {
						return;
					}
				}
			}

			if (!context.allowNetwork || context.signal.aborted) return;
			const apiKey = context.credential?.type === "oauth" ? context.credential.access : context.credential?.key;
			const config = await loadRadiusGatewayConfig(gateway, apiKey, context.signal);
			if (context.signal.aborted) return;
			const refreshed = getRadiusAllModelsFromConfig(id, config);
			await context.publish({
				persist: { models: refreshed, checkedAt: Date.now() },
				update: () => {
					dynamicModels = refreshed;
				},
			});
		},
		stream: (model, context, streamOptions) => streams.stream(model, context, streamOptions),
		streamSimple: (model, context, streamOptions) => streams.streamSimple(model, context, streamOptions),
		classify: (model, context, classifyOptions) => classifiers.classify(model, context, classifyOptions),
		generateImages: (model, context, imageOptions) => images.generateImages(model, context, imageOptions),
	};
}
