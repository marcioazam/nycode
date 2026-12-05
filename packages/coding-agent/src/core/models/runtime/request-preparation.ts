import {
	type AnyModel,
	type Api,
	type ApiStreamOptions,
	type AssistantImages,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type AuthOperationOptions,
	type AuthResult,
	type ClassifierApi,
	type ClassifierContext,
	type ClassifierModel,
	type ClassifierOptions,
	type ClassifierResult,
	type Context,
	clampThinkingLevel,
	type DeferredCancelOptions,
	type DeferredFetchOptions,
	type DeferredHandle,
	getOpenCodeSessionHeaders,
	type ImageApi,
	type ImageModel,
	type ImagesContext,
	type ImagesOptions,
	lazyStream,
	type Message,
	type Model,
	type ModelsApiStreamOptions,
	type ModelsClassifierOptions,
	type ModelsDeferredCancelOptions,
	type ModelsDeferredFetchOptions,
	ModelsError,
	type ModelsImagesOptions,
	type ModelsRequestTransforms,
	type ModelsSimpleStreamOptions,
	type ModelThinkingLevel,
	type MutableModels,
	normalizeContext,
	type Provider,
	type ProviderHeaders,
	type ProviderRequestOptions,
	type SimpleStreamOptions,
	type StreamOptions,
	withLeakHeal,
} from "@nycode/ai";
import {
	assertChatModel,
	assertClassifierInputSupported,
	assertClassifierModel,
	assertImageModel,
	classifierErrorResult,
	imageErrorResult,
} from "@nycode/ai/utils/model-operations";
import { type ProviderConfigInput, resolveConfiguredModelHeaders } from "../../providers/provider-composer.ts";
import type { ModelsJsonProvider } from "../model-config.ts";
import { findLatestResponse, isVirtualModel, type ModelRoute, type ModelRouteReason } from "../virtual-models.ts";
import type { VirtualModelRegistry } from "./virtual-model-registry.ts";

export interface ModelRuntimeAuthOverrides extends AuthOperationOptions {
	apiKey?: string;
	env?: Record<string, string>;
	/** Require this much remaining OAuth-token validity; defaults to five minutes. */
	minOAuthValidityMs?: number;
}

export interface RequestExecutionDeps {
	readonly models: MutableModels;
	getAuth(model: AnyModel, overrides: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	acquireProviderSlot(providerId: string, signal?: AbortSignal): Promise<() => void>;
	resolveModel(
		model: Model<Api>,
		messages: readonly Message[],
		options: {
			reason: ModelRouteReason;
			thinkingLevel: ModelThinkingLevel;
			signal?: AbortSignal;
			failed?: AssistantMessage;
			state?: unknown;
		},
	): Promise<ModelRoute>;
	streamSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): AssistantMessageEventStream;
}

export function mergeHeaders(
	base: ProviderHeaders | undefined,
	override: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
	if (!base && !override) return undefined;
	const merged = { ...base };
	for (const [name, value] of Object.entries(override ?? {})) {
		const lowerName = name.toLowerCase();
		for (const existingName of Object.keys(merged)) {
			if (existingName.toLowerCase() === lowerName) delete merged[existingName];
		}
		merged[name] = value;
	}
	return merged;
}

/** Resolve request auth for a provider or model, folding in model-level configured headers. */
export async function resolveAuthForTarget(
	models: MutableModels,
	providerOrModel: string | AnyModel,
	overrides: ModelRuntimeAuthOverrides,
	getConfig: (providerId: string) => ModelsJsonProvider | undefined,
	getExtension: (providerId: string) => ProviderConfigInput | undefined,
): Promise<AuthResult | undefined> {
	if (typeof providerOrModel === "string") return models.getAuth(providerOrModel, overrides);
	const resolution = await models.getAuth(providerOrModel, overrides);
	if (!resolution) return undefined;
	const configuredHeaders = resolveConfiguredModelHeaders(
		providerOrModel,
		getConfig(providerOrModel.provider),
		getExtension(providerOrModel.provider),
		{ ...(resolution.env ?? {}), ...(overrides.env ?? {}) },
	);
	const headers = mergeHeaders(resolution.auth.headers, configuredHeaders);
	return {
		...resolution,
		auth: {
			...resolution.auth,
			...(headers !== undefined ? { headers } : {}),
		},
	};
}

/** Resolve provider, auth, baseUrl, headers, and env for one model operation. */
export async function prepareModelRequest<
	TModel extends AnyModel,
	TOptions extends ProviderRequestOptions<TModel> & ModelsRequestTransforms,
>(
	models: MutableModels,
	getAuth: (model: AnyModel, overrides: ModelRuntimeAuthOverrides) => Promise<AuthResult | undefined>,
	model: TModel,
	options: TOptions | undefined,
): Promise<{
	provider: Provider;
	model: TModel;
	options: Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;
}> {
	const provider = models.getProvider(model.provider);
	if (!provider) throw new ModelsError("provider", `Unknown provider: ${model.provider}`);
	const resolution = await getAuth(model, {
		...(options?.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
		...(options?.env !== undefined ? { env: options.env } : {}),
		...(options?.signal !== undefined ? { signal: options.signal } : {}),
	});
	if (!resolution) throw new ModelsError("auth", `Provider is not configured: ${model.provider}`);

	const { transformHeaders, ...rawProviderOptions } = options ?? {};
	const providerOptions = rawProviderOptions as Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;
	const requestModel: TModel = resolution.auth.baseUrl ? { ...model, baseUrl: resolution.auth.baseUrl } : model;
	const sessionId =
		"sessionId" in providerOptions && typeof providerOptions.sessionId === "string"
			? providerOptions.sessionId
			: undefined;
	let headers = mergeHeaders(
		mergeHeaders(getOpenCodeSessionHeaders(requestModel, sessionId), resolution.auth.headers),
		providerOptions.headers,
	);
	if (transformHeaders) headers = await transformHeaders(headers ?? {});
	const env =
		resolution.env || providerOptions.env ? { ...(resolution.env ?? {}), ...(providerOptions.env ?? {}) } : undefined;
	const apiKey = providerOptions.apiKey ?? resolution.auth.apiKey;
	return {
		provider,
		model: requestModel,
		options: {
			...providerOptions,
			...(apiKey !== undefined ? { apiKey } : {}),
			...(headers !== undefined ? { headers } : {}),
			...(env !== undefined ? { env } : {}),
		} as Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>,
	};
}

export function executeStream<TApi extends Api>(
	deps: RequestExecutionDeps,
	model: Model<TApi>,
	context: Context,
	options?: ModelsApiStreamOptions<TApi>,
): AssistantMessageEventStream {
	const transcript = normalizeContext(context);
	return lazyStream(
		model,
		async () => {
			assertChatModel(model);
			const release = await deps.acquireProviderSlot(model.provider, options?.signal);
			try {
				const prepared = await prepareModelRequest(
					deps.models,
					deps.getAuth,
					model,
					options as (StreamOptions & ModelsRequestTransforms) | undefined,
				);
				const upstream = prepared.provider.stream(
					prepared.model,
					transcript,
					prepared.options as ApiStreamOptions<TApi>,
				);
				void upstream.result().finally(release);
				return upstream;
			} catch (error) {
				release();
				throw error;
			}
		},
		undefined,
		options?.signal,
	);
}

export function executeStreamSimple(
	deps: RequestExecutionDeps,
	model: Model<Api>,
	context: Context,
	options?: ModelsSimpleStreamOptions,
): AssistantMessageEventStream {
	const transcript = normalizeContext(context);
	if (isVirtualModel(model)) {
		// Requests outside the agent loop are routed here. Callers sized them before routing, so
		// cap the output budget to the routed model.
		return lazyStream(
			model,
			async () => {
				const route = await deps.resolveModel(model, transcript.messages, {
					reason: "direct",
					thinkingLevel: options?.reasoning ?? "off",
					...(options?.signal !== undefined ? { signal: options.signal } : {}),
				});
				const { maxTokens: limit } = route.model;
				const maxTokens = options?.maxTokens && limit > 0 ? Math.min(options.maxTokens, limit) : options?.maxTokens;
				const reasoning = route.thinkingLevel === "off" ? undefined : route.thinkingLevel;
				// Caller credentials were resolved for the virtual model's provider. Another provider
				// resolves its own, so they are not sent to the wrong vendor.
				const { apiKey, headers, env, maxTokens: _maxTokens, reasoning: _reasoning, ...rest } = options ?? {};
				const auth =
					route.model.provider === model.provider
						? {
								...(apiKey !== undefined ? { apiKey } : {}),
								...(headers !== undefined ? { headers } : {}),
								...(env !== undefined ? { env } : {}),
							}
						: {};
				return deps.streamSimple(route.model, context, {
					...rest,
					...auth,
					...(maxTokens !== undefined ? { maxTokens } : {}),
					...(reasoning !== undefined ? { reasoning } : {}),
				});
			},
			undefined,
			options?.signal,
		);
	}
	// Each replay attempt of the leak guard re-acquires the provider slot and re-prepares auth.
	return withLeakHeal(model, options?.env, options?.signal, () =>
		lazyStream(
			model,
			async () => {
				assertChatModel(model);
				const release = await deps.acquireProviderSlot(model.provider, options?.signal);
				try {
					const prepared = await prepareModelRequest(deps.models, deps.getAuth, model, options);
					const upstream = prepared.provider.streamSimple(
						prepared.model,
						transcript,
						prepared.options as SimpleStreamOptions,
					);
					void upstream.result().finally(release);
					return upstream;
				} catch (error) {
					release();
					throw error;
				}
			},
			undefined,
			options?.signal,
		),
	);
}

export function executeStreamDeferred(
	deps: RequestExecutionDeps,
	model: Model<Api>,
	handle: DeferredHandle,
	options?: ModelsDeferredFetchOptions,
): AssistantMessageEventStream {
	return lazyStream(
		model,
		async () => {
			assertChatModel(model);
			const prepared = await prepareModelRequest(deps.models, deps.getAuth, model, options);
			if (!prepared.provider.fetchDeferred) {
				throw new ModelsError("provider", `Provider ${model.provider} does not support deferred responses`);
			}
			return prepared.provider.fetchDeferred(prepared.model, handle, prepared.options as DeferredFetchOptions);
		},
		undefined,
		options?.signal,
	);
}

export async function executeCancelDeferred(
	deps: RequestExecutionDeps,
	model: Model<Api>,
	handle: DeferredHandle,
	options?: ModelsDeferredCancelOptions,
): Promise<void> {
	assertChatModel(model);
	const prepared = await prepareModelRequest(deps.models, deps.getAuth, model, options);
	if (!prepared.provider.cancelDeferred) {
		throw new ModelsError("provider", `Provider ${model.provider} does not support deferred responses`);
	}
	await prepared.provider.cancelDeferred(prepared.model, handle, prepared.options as DeferredCancelOptions);
}

export async function executeGenerateImages(
	deps: RequestExecutionDeps,
	model: ImageModel<ImageApi>,
	context: ImagesContext,
	options?: ModelsImagesOptions,
): Promise<AssistantImages> {
	try {
		assertImageModel(model);
		const prepared = await prepareModelRequest(deps.models, deps.getAuth, model, options);
		if (!prepared.provider.generateImages) {
			throw new ModelsError("provider", `Provider ${model.provider} does not support image generation`);
		}
		return await prepared.provider.generateImages(prepared.model, context, prepared.options as ImagesOptions);
	} catch (error) {
		return imageErrorResult(model, error, options?.signal?.aborted);
	}
}

export async function executeClassify(
	deps: RequestExecutionDeps,
	model: ClassifierModel<ClassifierApi>,
	context: ClassifierContext,
	options?: ModelsClassifierOptions,
): Promise<ClassifierResult> {
	try {
		assertClassifierModel(model);
		assertClassifierInputSupported(model, context);
		const prepared = await prepareModelRequest(deps.models, deps.getAuth, model, options);
		if (!prepared.provider.classify) {
			throw new ModelsError("provider", `Provider ${model.provider} does not support classification`);
		}
		return await prepared.provider.classify(prepared.model, context, prepared.options as ClassifierOptions);
	} catch (error) {
		return classifierErrorResult(model, error, options?.signal?.aborted);
	}
}

/** Route a virtual model to an authenticated physical catalog model and clamped thinking level. */
export async function resolveVirtualModelRoute(
	virtualModels: VirtualModelRegistry,
	getPhysicalModel: (providerId: string, modelId: string) => Model<Api> | undefined,
	hasConfiguredAuth: (providerId: string) => boolean,
	model: Model<Api>,
	messages: readonly Message[],
	options: {
		reason: ModelRouteReason;
		thinkingLevel: ModelThinkingLevel;
		signal?: AbortSignal;
		failed?: AssistantMessage;
		state?: unknown;
	},
): Promise<ModelRoute> {
	const name = `Virtual model ${model.provider}/${model.id}`;
	const virtual = virtualModels.get(model.provider, model.id);
	if (!virtual) throw new Error(`${name} is not registered.`);
	const { failed, signal, state, reason, thinkingLevel } = options;
	const latest = findLatestResponse(messages);
	const previousModel = latest && getPhysicalModel(latest.provider, latest.model);
	// A failed routing attempt names the virtual model; there is no physical request to report.
	const failedModel = failed && getPhysicalModel(failed.provider, failed.model);
	const route = await virtual.route({
		model,
		reason,
		thinkingLevel,
		...(signal !== undefined ? { signal } : {}),
		...(state !== undefined ? { state } : {}),
		...(previousModel && latest
			? {
					previous: {
						model: previousModel,
						...(latest.thinkingLevel !== undefined ? { thinkingLevel: latest.thinkingLevel } : {}),
					},
				}
			: {}),
		...(failedModel && failed
			? {
					failed: {
						model: failedModel,
						...(failed.thinkingLevel !== undefined ? { thinkingLevel: failed.thinkingLevel } : {}),
						message: failed,
					},
				}
			: {}),
		messages,
	});
	const target = getPhysicalModel(route.model.provider, route.model.id);
	const routed = `${name} routed to ${route.model.provider}/${route.model.id}`;
	if (!target) throw new Error(`${routed}, which is not a physical model.`);
	if (!hasConfiguredAuth(target.provider)) throw new Error(`${routed}, which has no credentials.`);
	return {
		model: target,
		thinkingLevel: clampThinkingLevel(target, route.thinkingLevel),
		...(route.state !== undefined ? { state: route.state } : {}),
	};
}
