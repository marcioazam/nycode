import {
	type AnyModel,
	type Api,
	type ClassifierApi,
	type ClassifierModel,
	type ImageApi,
	isModelType,
	type Model,
	type Provider,
} from "@nycode/ai";
import type { ModelsJsonModel, ModelsJsonModelOverride, ModelsJsonProvider } from "../models/model-config.ts";

interface ProviderModelConfigBase {
	id: string;
	name: string;
	api?: string;
	baseUrl?: string;
	input: ("text" | "image")[];
	inputLimits?: AnyModel["inputLimits"];
	cost: AnyModel["cost"];
	headers?: Record<string, string>;
}

export interface ProviderChatModelConfig extends ProviderModelConfigBase {
	type?: "chat";
	api?: Api;
	reasoning: boolean;
	thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
	promptCache?: Model<Api>["promptCache"];
	contextWindow: number;
	maxTokens: number;
	samplingParams?: Model<Api>["samplingParams"];
	samplingParamsByThinkingLevel?: Model<Api>["samplingParamsByThinkingLevel"];
	compat?: Model<Api>["compat"];
}

export interface ProviderImageModelConfig extends ProviderModelConfigBase {
	type: "image";
	api?: ImageApi;
	output: ("text" | "image")[];
}

export interface ProviderClassifierModelConfig extends ProviderModelConfigBase {
	type: "classifier";
	api?: ClassifierApi;
	contextWindow: number;
	compat?: ClassifierModel<ClassifierApi>["compat"];
}

export type ProviderModelConfig = ProviderChatModelConfig | ProviderImageModelConfig | ProviderClassifierModelConfig;

export interface ExtensionModelLayerInput {
	baseUrl?: string;
	api?: Api;
	models?: ProviderModelConfig[];
}

export function getAllProviderModels(provider: Provider | undefined): readonly AnyModel[] {
	return provider ? (provider.getAllModels?.() ?? provider.getModels()) : [];
}

export function getModelOverride(
	config: ModelsJsonProvider | undefined,
	modelId: string,
): ModelsJsonModelOverride | undefined {
	const overrides = config?.modelOverrides;
	return overrides && Object.hasOwn(overrides, modelId) ? overrides[modelId] : undefined;
}

function mergeCompat(
	base: Model<Api>["compat"],
	override: Model<Api>["compat"] | ModelsJsonModelOverride["compat"],
): Model<Api>["compat"] {
	if (!override) return base;
	const merged = { ...base, ...override } as NonNullable<Model<Api>["compat"]>;
	const baseNested = base as Record<string, unknown> | undefined;
	const overrideNested = override as Record<string, unknown>;
	const mergedNested = merged as Record<string, unknown>;
	for (const key of ["openRouterRouting", "vercelGatewayRouting", "chatTemplateKwargs", "chatTemplateArgs"] as const) {
		const baseValue = baseNested?.[key];
		const overrideValue = overrideNested[key];
		if (
			(typeof baseValue === "object" && baseValue !== null) ||
			(typeof overrideValue === "object" && overrideValue !== null)
		) {
			mergedNested[key] = { ...(baseValue as object | undefined), ...(overrideValue as object | undefined) };
		}
	}
	return merged;
}

function mergeInputLimits(
	base: Model<Api>["inputLimits"],
	override: ModelsJsonModelOverride["inputLimits"],
): Model<Api>["inputLimits"] {
	if (!override) return base;
	const mergedResize = override.images?.resize
		? { ...base?.images?.resize, ...override.images.resize }
		: base?.images?.resize;
	const mergedImages = override.images
		? {
				...base?.images,
				...override.images,
				...(mergedResize !== undefined ? { resize: mergedResize } : {}),
			}
		: base?.images;
	return { ...base, ...override, ...(mergedImages !== undefined ? { images: mergedImages } : {}) };
}

function mergeSamplingParamsByThinkingLevel(
	base: Model<Api>["samplingParamsByThinkingLevel"],
	override: Model<Api>["samplingParamsByThinkingLevel"],
): Model<Api>["samplingParamsByThinkingLevel"] {
	if (!override) return base;
	const merged = { ...base };
	for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const) {
		const params = override[level];
		if (params) merged[level] = { ...base?.[level], ...params };
	}
	return merged;
}

export function applyModelOverride(model: Model<Api>, override: ModelsJsonModelOverride): Model<Api> {
	const thinkingLevelMap = override.thinkingLevelMap
		? { ...model.thinkingLevelMap, ...override.thinkingLevelMap }
		: model.thinkingLevelMap;
	const inputLimits = mergeInputLimits(model.inputLimits, override.inputLimits);
	const imageOutput = override.cost?.imageOutput ?? model.cost.imageOutput;
	const tiers = override.cost?.tiers ?? model.cost.tiers;
	const cost = override.cost
		? {
				input: override.cost.input ?? model.cost.input,
				output: override.cost.output ?? model.cost.output,
				cacheRead: override.cost.cacheRead ?? model.cost.cacheRead,
				cacheWrite: override.cost.cacheWrite ?? model.cost.cacheWrite,
				...(imageOutput !== undefined ? { imageOutput } : {}),
				...(tiers !== undefined ? { tiers } : {}),
			}
		: model.cost;
	const promptCache = override.promptCache ? { ...model.promptCache, ...override.promptCache } : model.promptCache;
	const samplingParams = override.samplingParams
		? { ...model.samplingParams, ...override.samplingParams }
		: model.samplingParams;
	const samplingParamsByThinkingLevel = mergeSamplingParamsByThinkingLevel(
		model.samplingParamsByThinkingLevel,
		override.samplingParamsByThinkingLevel,
	);
	const compat = mergeCompat(model.compat, override.compat);
	return {
		...model,
		name: override.name ?? model.name,
		reasoning: override.reasoning ?? model.reasoning,
		...(thinkingLevelMap !== undefined ? { thinkingLevelMap } : {}),
		input: (override.input as ("text" | "image")[] | undefined) ?? model.input,
		...(inputLimits !== undefined ? { inputLimits } : {}),
		cost,
		...(promptCache !== undefined ? { promptCache } : {}),
		contextWindow: override.contextWindow ?? model.contextWindow,
		maxTokens: override.maxTokens ?? model.maxTokens,
		...(samplingParams !== undefined ? { samplingParams } : {}),
		...(samplingParamsByThinkingLevel !== undefined ? { samplingParamsByThinkingLevel } : {}),
		...(compat !== undefined ? { compat } : {}),
	};
}

function modelFromJson(
	providerId: string,
	definition: ModelsJsonModel,
	providerConfig: ModelsJsonProvider,
	defaults: Model<Api> | undefined,
): Model<Api> {
	const api = definition.api ?? providerConfig.api ?? defaults?.api;
	if (!api) {
		throw new Error(
			`Provider ${providerId}, model ${definition.id}: no "api" specified. Set at provider or model level.`,
		);
	}
	const baseUrl = definition.baseUrl ?? providerConfig.baseUrl ?? defaults?.baseUrl;
	if (!baseUrl) throw new Error(`Provider ${providerId}: "baseUrl" is required when defining custom models.`);
	if (definition.contextWindow !== undefined && definition.contextWindow <= 0) {
		throw new Error(`Provider ${providerId}, model ${definition.id}: invalid contextWindow`);
	}
	if (definition.maxTokens !== undefined && definition.maxTokens <= 0) {
		throw new Error(`Provider ${providerId}, model ${definition.id}: invalid maxTokens`);
	}
	const compat = mergeCompat(providerConfig.compat, definition.compat);
	return {
		id: definition.id,
		name: definition.name ?? definition.id,
		api: api as Api,
		provider: providerId,
		baseUrl,
		reasoning: definition.reasoning ?? false,
		...(definition.thinkingLevelMap !== undefined ? { thinkingLevelMap: definition.thinkingLevelMap } : {}),
		input: (definition.input ?? ["text"]) as ("text" | "image")[],
		...(definition.inputLimits !== undefined ? { inputLimits: definition.inputLimits } : {}),
		cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		...(definition.promptCache !== undefined ? { promptCache: definition.promptCache } : {}),
		contextWindow: definition.contextWindow ?? 128000,
		maxTokens: definition.maxTokens ?? 16384,
		...(definition.samplingParams !== undefined ? { samplingParams: definition.samplingParams } : {}),
		...(definition.samplingParamsByThinkingLevel !== undefined
			? { samplingParamsByThinkingLevel: definition.samplingParamsByThinkingLevel }
			: {}),
		...(compat !== undefined ? { compat } : {}),
	};
}

function findModelDefaults(models: readonly AnyModel[], modelId: string, api?: Api): Model<Api> | undefined {
	const chatModels = models.filter((model) => isModelType(model, "chat"));
	return (
		chatModels.find((model) => model.id === modelId) ??
		(api ? chatModels.find((model) => model.api === api) : undefined) ??
		chatModels.find((model) => model.api === "openai-completions") ??
		chatModels[0]
	);
}

function findExtensionModelDefaults(
	models: readonly AnyModel[],
	definition: ProviderModelConfig,
): AnyModel | undefined {
	const type = definition.type ?? "chat";
	const candidates = models.filter((model) => isModelType(model, type));
	return (
		candidates.find((model) => model.id === definition.id) ??
		(definition.api ? candidates.find((model) => model.api === definition.api) : undefined) ??
		(type === "chat" ? candidates.find((model) => model.api === "openai-completions") : undefined) ??
		candidates[0]
	);
}

function extensionModelFromDefinition(
	providerId: string,
	models: readonly AnyModel[],
	config: ExtensionModelLayerInput,
	definition: ProviderModelConfig,
): AnyModel {
	const type = definition.type ?? "chat";
	const defaults = findExtensionModelDefaults(models, definition);
	const api = definition.api ?? (type === "chat" ? config.api : undefined) ?? defaults?.api;
	if (!api) {
		throw new Error(
			`Provider ${providerId}, model ${definition.id}: no "api" specified. Set it at model level${type === "chat" ? " or provider level" : ""}.`,
		);
	}
	const baseUrl = definition.baseUrl ?? config.baseUrl ?? defaults?.baseUrl;
	if (!baseUrl) throw new Error(`Provider ${providerId}: "baseUrl" is required when defining custom models.`);
	if (definition.type === "image") {
		const { headers: _rawHeaders, ...rest } = definition;
		return { ...rest, api: api as ImageApi, provider: providerId, baseUrl };
	}
	if (definition.type === "classifier") {
		const { headers: _rawHeaders, ...rest } = definition;
		return { ...rest, api: api as ClassifierApi, provider: providerId, baseUrl };
	}
	const { headers: _rawHeaders, ...rest } = definition;
	return { ...rest, api: api as Api, provider: providerId, baseUrl };
}

export function applyModelsJson(
	providerId: string,
	baseModels: readonly AnyModel[],
	config: ModelsJsonProvider | undefined,
): AnyModel[] {
	if (!config) return [...baseModels];
	if (config.oauth && !config.baseUrl) {
		throw new Error(`Provider ${providerId}: "baseUrl" is required when "oauth" is set.`);
	}
	const hasOverrides = config.modelOverrides && Object.keys(config.modelOverrides).length > 0;
	if (
		!config.models?.length &&
		!config.baseUrl &&
		!config.headers &&
		!config.compat &&
		!hasOverrides &&
		!config.apiKey &&
		!config.oauth &&
		config.authHeader === undefined
	) {
		throw new Error(
			`Provider ${providerId}: must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`,
		);
	}

	const models: AnyModel[] = baseModels.map((model) => {
		const baseUrl = config.oauth === "radius" ? model.baseUrl : (config.baseUrl ?? model.baseUrl);
		if (isModelType(model, "chat")) {
			const compat = mergeCompat(model.compat, config.compat);
			return compat !== undefined ? { ...model, baseUrl, compat } : { ...model, baseUrl };
		}
		// Classifier APIs read their own compat fields, such as how a System One service takes images.
		if (isModelType(model, "classifier") && config.compat) {
			return { ...model, baseUrl, compat: { ...model.compat, ...config.compat } };
		}
		return { ...model, baseUrl };
	});
	for (const definition of config.models ?? []) {
		const existingIndex = models.findIndex((model) => isModelType(model, "chat") && model.id === definition.id);
		const defaults = findModelDefaults(models, definition.id, definition.api ?? config.api);
		const model = modelFromJson(providerId, definition, config, defaults);
		if (existingIndex >= 0) models[existingIndex] = model;
		else models.push(model);
	}
	return models;
}

export function applyExtension(
	providerId: string,
	models: readonly AnyModel[],
	config: ExtensionModelLayerInput | undefined,
): AnyModel[] {
	if (!config) return [...models];
	if (!config.models) {
		const baseUrl = config.baseUrl;
		return baseUrl ? models.map((model) => ({ ...model, baseUrl })) : [...models];
	}
	return config.models.map((definition) => extensionModelFromDefinition(providerId, models, config, definition));
}
