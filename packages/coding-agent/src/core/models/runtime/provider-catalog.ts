import type { Api, Model, MutableModels, Provider } from "@nycode/ai";
import * as builtinProviderCatalog from "@nycode/ai/providers/all";
import { personalizeOpenRouterCatalog } from "@nycode/ai/providers/openrouter";
import {
	type AuthStatus,
	type CompatibilityRequestConfig,
	composeModelProvider,
	configuredRequestAuthStatus,
	type ProviderConfigInput,
	resolveCompatibilityRequestConfig,
	validateExtensionProvider,
} from "../../providers/provider-composer.ts";
import { getRadiusGatewayUrl } from "../../providers/radius/radius.ts";
import { withPersonalizedCatalog, withRemoteCatalog } from "../../providers/remote-catalog-provider.ts";
import { ModelConfig, type ModelsJsonProvider } from "../model-config.ts";
import { withVirtualModels } from "../virtual-models.ts";
import type { VirtualModelRegistry } from "./virtual-model-registry.ts";

/** Build the default built-in provider list with optional remote catalog overlays and Radius gateway. */
export function createBuiltinProviders(catalogBaseUrl: string | undefined): Provider[] {
	const builtinModelDataGeneratedAt = builtinProviderCatalog.getBuiltinModelDataGeneratedAt();
	const providers = builtinProviderCatalog.builtinProviders().map((provider) => {
		// OpenRouter narrows the catalog to the models, limits and prices of the user's key.
		if (provider.id === "openrouter") {
			return withPersonalizedCatalog(
				provider,
				personalizeOpenRouterCatalog,
				catalogBaseUrl,
				builtinModelDataGeneratedAt,
			);
		}
		return withRemoteCatalog(provider, catalogBaseUrl, builtinModelDataGeneratedAt);
	});
	// Radius has no default gateway: the built-in provider exists only with NYCODE_RADIUS_GATEWAY.
	const radiusGateway = getRadiusGatewayUrl();
	if (radiusGateway) providers.push(builtinProviderCatalog.radiusProvider({ gateway: radiusGateway }));
	return providers;
}

/**
 * Owns the layered provider catalog: built-in providers, `models.json` overlays (including Radius
 * providers), native and extension-registered providers, and composition errors.
 */
export class ProviderCatalog {
	readonly #models: MutableModels;
	readonly #virtualModels: VirtualModelRegistry;
	readonly #modelsPath: string | undefined;
	readonly #defaultBuiltins: ReadonlyMap<string, Provider>;
	readonly #builtins = new Map<string, Provider>();
	readonly #nativeExtensionProviders = new Map<string, Provider>();
	readonly #extensionProviders = new Map<string, ProviderConfigInput>();
	readonly #compositionErrors = new Map<string, string>();
	#config: ModelConfig;

	constructor(
		models: MutableModels,
		virtualModels: VirtualModelRegistry,
		config: ModelConfig,
		modelsPath: string | undefined,
		providers: readonly Provider[],
	) {
		this.#models = models;
		this.#virtualModels = virtualModels;
		this.#config = config;
		this.#modelsPath = modelsPath;
		this.#defaultBuiltins = new Map(providers.map((provider) => [provider.id, provider]));
		this.configureRadiusProviders();
		this.rebuildProviders();
	}

	async reloadConfig(): Promise<void> {
		this.#config = await ModelConfig.load(this.#modelsPath);
		this.configureRadiusProviders();
	}

	configureRadiusProviders(): void {
		this.#builtins.clear();
		for (const [providerId, provider] of this.#defaultBuiltins) this.#builtins.set(providerId, provider);
		for (const providerId of this.#config.getProviderIds()) {
			const config = this.#config.getProvider(providerId);
			if (config?.oauth !== "radius" || !config.baseUrl) continue;
			this.#builtins.set(
				providerId,
				builtinProviderCatalog.radiusProvider({
					id: providerId,
					name: config.name ?? providerId,
					gateway: config.baseUrl.replace(/\/v1\/?$/u, ""),
				}),
			);
		}
	}

	#providerIds(): Set<string> {
		return new Set([
			...this.#builtins.keys(),
			...this.#nativeExtensionProviders.keys(),
			...this.#config.getProviderIds(),
			...this.#extensionProviders.keys(),
			...this.#virtualModels.providerIds(),
		]);
	}

	/** The provider without virtual models, or undefined when nothing defines it. */
	#composeProvider(providerId: string): Provider | undefined {
		const base = this.#nativeExtensionProviders.get(providerId) ?? this.#builtins.get(providerId);
		const extension = this.#extensionProviders.get(providerId);
		if (!this.#config.getProvider(providerId) && !extension) {
			// No overlays: use the builtin untouched so its auth/login/stream behavior is exact.
			this.#compositionErrors.delete(providerId);
			return base;
		}
		try {
			const provider = composeModelProvider(providerId, base, this.#config, extension);
			this.#compositionErrors.delete(providerId);
			return provider;
		} catch (error) {
			this.#compositionErrors.set(providerId, error instanceof Error ? error.message : String(error));
			return base;
		}
	}

	/** Returns the provider without virtual models, or undefined when only virtual models define it. */
	recomposeProvider(providerId: string): Provider | undefined {
		const provider = this.#composeProvider(providerId);
		const virtualModels = this.#virtualModels.models(providerId);
		if (virtualModels.length > 0) this.#models.setProvider(withVirtualModels(providerId, provider, virtualModels));
		else if (provider) this.#models.setProvider(provider);
		else this.#models.deleteProvider(providerId);
		return provider;
	}

	rebuildProviders(): void {
		this.#models.clearProviders();
		this.#compositionErrors.clear();
		for (const providerId of this.#providerIds()) this.recomposeProvider(providerId);
	}

	registerNativeProvider(provider: Provider): AuthStatus | undefined {
		if (!provider.id.trim()) throw new Error("Provider id must not be empty.");
		this.#extensionProviders.delete(provider.id);
		this.#nativeExtensionProviders.set(provider.id, provider);
		this.recomposeProvider(provider.id);
		return configuredRequestAuthStatus(this.#config.getProvider(provider.id), undefined);
	}

	registerProvider(
		providerId: string,
		config: ProviderConfigInput,
	): { effective: ProviderConfigInput; configuredStatus: AuthStatus | undefined } {
		// Validate the incoming registration on its own, like the legacy registry:
		// a broken re-registration must throw without touching the stored config.
		validateExtensionProvider(
			providerId,
			this.#builtins.get(providerId),
			this.#config.getProvider(providerId),
			config,
		);
		this.#nativeExtensionProviders.delete(providerId);
		// Re-registration merges defined values over the previous registration and
		// preserves undefined ones, matching the legacy ModelRegistry contract.
		const previous = this.#extensionProviders.get(providerId);
		const effective: ProviderConfigInput = { ...previous };
		for (const [key, value] of Object.entries(config)) {
			if (value !== undefined) (effective as Record<string, unknown>)[key] = value;
		}
		this.#extensionProviders.set(providerId, effective);
		this.recomposeProvider(providerId);
		return {
			effective,
			configuredStatus: configuredRequestAuthStatus(this.#config.getProvider(providerId), effective),
		};
	}

	unregisterProvider(providerId: string): void {
		this.#extensionProviders.delete(providerId);
		this.#nativeExtensionProviders.delete(providerId);
		this.recomposeProvider(providerId);
	}

	getProviderConfig(providerId: string): ModelsJsonProvider | undefined {
		return this.#config.getProvider(providerId);
	}

	getRegisteredProviderConfig(providerId: string): ProviderConfigInput | undefined {
		return this.#extensionProviders.get(providerId);
	}

	getRegisteredProviderIds(): readonly string[] {
		return [...new Set([...this.#extensionProviders.keys(), ...this.#nativeExtensionProviders.keys()])];
	}

	getRegisteredNativeProvider(providerId: string): Provider | undefined {
		return this.#nativeExtensionProviders.get(providerId);
	}

	getConfiguredAuthStatus(providerId: string): AuthStatus | undefined {
		return configuredRequestAuthStatus(
			this.#config.getProvider(providerId),
			this.#extensionProviders.get(providerId),
		);
	}

	getCompatibilityRequestConfig(model: Model<Api>): CompatibilityRequestConfig {
		return resolveCompatibilityRequestConfig(
			model,
			this.#config.getProvider(model.provider),
			this.#extensionProviders.get(model.provider),
		);
	}

	getCompositionError(providerId: string): string | undefined {
		return this.#compositionErrors.get(providerId);
	}

	getErrors(): string[] {
		const errors: string[] = [];
		const configError = this.#config.getError();
		if (configError) errors.push(configError);
		for (const [providerId, error] of this.#compositionErrors) {
			errors.push(`Provider "${providerId}": ${error}`);
		}
		return errors;
	}
}
