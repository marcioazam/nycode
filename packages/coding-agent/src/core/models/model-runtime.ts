import { dirname, join } from "node:path";
import {
	type AnyModel,
	type Api,
	type AssistantImages,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type AuthCheck,
	type AuthInteraction,
	type AuthOperationOptions,
	type AuthResult,
	type AuthType,
	type ClassifierApi,
	type ClassifierContext,
	type ClassifierModel,
	type ClassifierResult,
	type Context,
	type Credential,
	type CredentialInfo,
	type CredentialStore,
	createModels,
	type DeferredHandle,
	type ImageApi,
	type ImageModel,
	type ImagesContext,
	type LoginOptions,
	type Message,
	type Model,
	type Models,
	type ModelsApiStreamOptions,
	type ModelsClassifierOptions,
	type ModelsDeferredCancelOptions,
	type ModelsDeferredFetchOptions,
	type ModelsImagesOptions,
	type ModelsRefreshOptions,
	type ModelsRefreshResult,
	type ModelsSimpleStreamOptions,
	type ModelsStore,
	type ModelThinkingLevel,
	type ModelType,
	type ModelTypeMap,
	type MutableModels,
	type Provider,
} from "@nycode/ai";
import { operationSignal } from "../../async/abort.ts";
import { getAgentDir } from "../../config.ts";
import { isOfflineModeEnabled } from "../../management-http/offline-mode.ts";
import { AuthStorage as DefaultAuthStorage } from "../auth/auth-storage.ts";
import { RuntimeCredentials } from "../auth/runtime-credentials.ts";
import type { AuthStatus, CompatibilityRequestConfig, ProviderConfigInput } from "../providers/provider-composer.ts";
import { ModelConfig } from "./model-config.ts";
import { FileModelsStore, InMemoryCodingAgentModelsStore } from "./models-store.ts";
import { AvailabilityTracker } from "./runtime/availability-tracker.ts";
import { CredentialOperationQueue } from "./runtime/credential-operation-queue.ts";
import { createBuiltinProviders, ProviderCatalog } from "./runtime/provider-catalog.ts";
import { ProviderSlots } from "./runtime/provider-slots.ts";
import {
	executeCancelDeferred,
	executeClassify,
	executeGenerateImages,
	executeStream,
	executeStreamDeferred,
	executeStreamSimple,
	type ModelRuntimeAuthOverrides,
	type RequestExecutionDeps,
	resolveAuthForTarget,
	resolveVirtualModelRoute,
} from "./runtime/request-preparation.ts";
import { VirtualModelRegistry } from "./runtime/virtual-model-registry.ts";
import {
	isVirtualModel,
	type ModelRoute,
	type ModelRouteReason,
	type VirtualModelDefinition,
} from "./virtual-models.ts";

export type { ModelRuntimeAuthOverrides };

export interface CreateModelRuntimeOptions {
	/** Credential storage. Defaults to the file at authPath. */
	credentials?: CredentialStore;
	authPath?: string;
	modelsPath?: string | null;
	modelsStore?: ModelsStore;
	modelsStorePath?: string;
	/** Allow create() to refresh model catalogs over the network. Defaults to false. */
	allowModelNetwork?: boolean;
	/** Timeout for the create-time network model refresh. */
	modelRefreshTimeoutMs?: number;
	/**
	 * Base URL of a model catalog server. Falls back to `NYCODE_MODEL_CATALOG_URL`; without either, the runtime
	 * uses only the built-in model data and never requests a remote catalog.
	 */
	catalogBaseUrl?: string;
	/** Optional caller cancellation for initial cache restoration and availability checks. */
	signal?: AbortSignal;
	/** Skip initial catalog and availability refresh. Static models remain available. */
	refreshOnCreate?: boolean;
}

export type CredentialSynchronizationOperation = "login" | "logout" | "setRuntimeApiKey" | "removeRuntimeApiKey";

/** Credentials changed successfully, but the local model/auth snapshot could not be synchronized. */
export class CredentialSynchronizationError extends Error {
	readonly providerId: string;
	readonly operation: CredentialSynchronizationOperation;
	readonly credential: Credential | undefined;

	constructor(
		providerId: string,
		operation: CredentialSynchronizationOperation,
		credential: Credential | undefined,
		options: ErrorOptions,
	) {
		super(`Credential ${operation} committed for ${providerId}, but local synchronization failed`, options);
		this.name = "CredentialSynchronizationError";
		this.providerId = providerId;
		this.operation = operation;
		this.credential = credential;
	}
}

/** Configured nycode-ai Models collection used by coding-agent and SDK consumers. */
export class ModelRuntime implements Models {
	readonly #models: MutableModels;
	readonly #credentials: RuntimeCredentials;
	readonly #virtualModels = new VirtualModelRegistry();
	readonly #catalog: ProviderCatalog;
	readonly #availability: AvailabilityTracker;
	readonly #credentialQueue = new CredentialOperationQueue();
	readonly #providerSlots = new ProviderSlots();
	readonly #modelNetworkEnabled: boolean;
	readonly #requestDeps: RequestExecutionDeps;

	private constructor(
		credentials: RuntimeCredentials,
		config: ModelConfig,
		modelsPath: string | undefined,
		modelsStore: ModelsStore,
		providers: readonly Provider[],
		modelNetworkEnabled: boolean,
	) {
		this.#credentials = credentials;
		this.#modelNetworkEnabled = modelNetworkEnabled;
		this.#models = createModels({ credentials, modelsStore });
		this.#catalog = new ProviderCatalog(this.#models, this.#virtualModels, config, modelsPath, providers);
		this.#availability = new AvailabilityTracker(this.#models, this.#credentials);
		this.#availability.syncCatalog();
		this.#requestDeps = {
			models: this.#models,
			getAuth: (target, overrides) => this.getAuth(target, overrides),
			acquireProviderSlot: (providerId, signal) => this.acquireProviderSlot(providerId, signal),
			resolveModel: (model, messages, options) => this.resolveModel(model, messages, options),
			streamSimple: (model, context, options) => this.streamSimple(model, context, options),
		};
	}

	static async create(options: CreateModelRuntimeOptions = {}): Promise<ModelRuntime> {
		const credentials = new RuntimeCredentials(options.credentials ?? DefaultAuthStorage.create(options.authPath));
		const modelsPath =
			options.modelsPath === null ? undefined : (options.modelsPath ?? join(getAgentDir(), "models.json"));
		const config = await ModelConfig.load(modelsPath);
		const modelsStore =
			options.modelsStore ??
			(modelsPath
				? new FileModelsStore(options.modelsStorePath ?? join(dirname(modelsPath), "models-store.json"))
				: new InMemoryCodingAgentModelsStore());
		const catalogBaseUrl = options.catalogBaseUrl ?? (process.env.NYCODE_MODEL_CATALOG_URL?.trim() || undefined);
		const providers = createBuiltinProviders(catalogBaseUrl);
		const runtime = new ModelRuntime(
			credentials,
			config,
			modelsPath,
			modelsStore,
			providers,
			!isOfflineModeEnabled(),
		);
		const refreshFromNetwork = runtime.#modelNetworkEnabled && options.allowModelNetwork === true;
		const controller =
			refreshFromNetwork && options.modelRefreshTimeoutMs !== undefined ? new AbortController() : undefined;
		const timeout = controller ? setTimeout(() => controller.abort(), options.modelRefreshTimeoutMs) : undefined;
		const signal = controller
			? options.signal
				? AbortSignal.any([options.signal, controller.signal])
				: controller.signal
			: options.signal;
		try {
			if (options.refreshOnCreate !== false) {
				await runtime.refresh({
					allowNetwork: refreshFromNetwork,
					...(signal !== undefined ? { signal } : {}),
				});
			}
		} finally {
			if (timeout) clearTimeout(timeout);
		}
		return runtime;
	}

	getProviders(): readonly Provider[] {
		return this.#models.getProviders();
	}

	getProvider(providerId: string): Provider | undefined {
		return this.#models.getProvider(providerId);
	}

	getModels(providerId?: string): readonly Model<Api>[] {
		return this.#models.getModels(providerId);
	}

	getModel(providerId: string, modelId: string): Model<Api> | undefined {
		return this.#models.getModel(providerId, modelId);
	}

	getModelsOfType<TType extends ModelType>(type: TType, providerId?: string): readonly ModelTypeMap[TType][] {
		return this.#models.getModelsOfType(type, providerId);
	}

	getModelOfType<TType extends ModelType>(
		type: TType,
		providerId: string,
		modelId: string,
	): ModelTypeMap[TType] | undefined {
		return this.#models.getModelOfType(type, providerId, modelId);
	}

	getAllModels(providerId?: string): readonly AnyModel[] {
		return this.#models.getAllModels(providerId);
	}

	getAvailableOfType<TType extends ModelType>(
		type: TType,
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly ModelTypeMap[TType][]> {
		return this.#models.getAvailableOfType(type, providerId, options);
	}

	getAllAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly AnyModel[]> {
		return this.#models.getAllAvailable(providerId, options);
	}

	async checkAuth(providerId: string, options?: AuthOperationOptions): Promise<AuthCheck | undefined> {
		return this.#models.checkAuth(providerId, options);
	}

	async getAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly Model<Api>[]> {
		if (providerId) return this.#availability.getAvailable(providerId, options);
		await this.#availability.refreshAll(options?.signal);
		return this.#availability.snapshot.available;
	}

	getAvailableSnapshot(): readonly Model<Api>[] {
		return this.#availability.snapshot.available;
	}

	getError(): string | undefined {
		const errors = this.#catalog.getErrors();
		const availabilityError = this.#availability.error;
		if (availabilityError) errors.push(`Availability refresh: ${availabilityError}`);
		return errors.length > 0 ? errors.join("\n\n") : undefined;
	}

	getRegisteredProviderConfig(providerId: string): ProviderConfigInput | undefined {
		return this.#catalog.getRegisteredProviderConfig(providerId);
	}

	getRegisteredProviderIds(): readonly string[] {
		return this.#catalog.getRegisteredProviderIds();
	}

	getRegisteredNativeProvider(providerId: string): Provider | undefined {
		return this.#catalog.getRegisteredNativeProvider(providerId);
	}

	/** @internal Compatibility fallback for ModelRegistry when provider auth is unconfigured. */
	getCompatibilityRequestConfig(model: Model<Api>): CompatibilityRequestConfig {
		return this.#catalog.getCompatibilityRequestConfig(model);
	}

	isUsingOAuth(providerId: string): boolean {
		return this.#availability.snapshot.auth.get(providerId)?.type === "oauth";
	}

	isUsingSubscription(providerId: string): boolean {
		return this.isUsingOAuth(providerId) && this.#models.getProvider(providerId)?.auth.oauth?.isSubscription === true;
	}

	hasConfiguredAuth(providerId: string): boolean {
		return this.#availability.snapshot.configuredProviders.has(providerId);
	}

	getAuth(providerId: string, overrides?: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	getAuth(model: AnyModel, overrides?: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	getAuth(
		providerOrModel: string | AnyModel,
		overrides: ModelRuntimeAuthOverrides = {},
	): Promise<AuthResult | undefined> {
		return resolveAuthForTarget(
			this.#models,
			providerOrModel,
			overrides,
			(providerId) => this.#catalog.getProviderConfig(providerId),
			(providerId) => this.#catalog.getRegisteredProviderConfig(providerId),
		);
	}

	async #synchronizeCredentialState(
		providerId: string,
		operation: CredentialSynchronizationOperation,
		credential: Credential | undefined,
		signal: AbortSignal,
	): Promise<void> {
		try {
			signal.throwIfAborted();
			this.#catalog.recomposeProvider(providerId);
			const compositionError = this.#catalog.getCompositionError(providerId);
			if (compositionError) throw new Error(compositionError);
			const result = await this.#models.refresh({ allowNetwork: false, providers: [providerId], signal });
			if (result.aborted) signal.throwIfAborted();
			const refreshError = result.errors.get(providerId);
			if (refreshError) throw refreshError;
			this.#availability.syncCatalog();
			await this.#availability.refreshProvider(providerId, signal);
		} catch (cause) {
			throw new CredentialSynchronizationError(providerId, operation, credential, { cause });
		}
	}

	setRuntimeApiKey(providerId: string, apiKey: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.#credentialQueue.enqueue(providerId, signal, async () => {
			this.#credentials.setRuntimeApiKey(providerId, apiKey);
			await this.#synchronizeCredentialState(
				providerId,
				"setRuntimeApiKey",
				{ type: "api_key", key: apiKey },
				signal,
			);
		});
	}

	removeRuntimeApiKey(providerId: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.#credentialQueue.enqueue(providerId, signal, async () => {
			this.#credentials.removeRuntimeApiKey(providerId);
			await this.#synchronizeCredentialState(providerId, "removeRuntimeApiKey", undefined, signal);
		});
	}

	/**
	 * Wait until credential writes already in progress finish, such as an OAuth refresh started by a
	 * background catalog refresh. Call before the process exits so a rotated token is not lost.
	 */
	settleCredentialWrites(): Promise<void> {
		return this.#credentials.settled();
	}

	listCredentials(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		return this.#credentials.list(options);
	}

	getProviderAuthStatus(providerId: string): AuthStatus {
		if (this.#credentials.hasRuntimeApiKey(providerId)) return { configured: true, source: "runtime" };
		const snapshot = this.#availability.snapshot;
		// A stored credential owns the provider, so it is configured only when it resolves. A failing
		// `!command` key leaves it unresolved, and requests fail with it (#12164). The source still says
		// that a stored credential exists, so the UI can tell this apart from no credential at all.
		if (snapshot.storedProviders.has(providerId)) {
			return { configured: snapshot.configuredProviders.has(providerId), source: "stored" };
		}
		const configured = this.#catalog.getConfiguredAuthStatus(providerId);
		if (configured) return configured;
		const check = snapshot.auth.get(providerId);
		return check
			? { configured: true, source: "environment", ...(check.source !== undefined ? { label: check.source } : {}) }
			: { configured: false };
	}

	/** Configure per-provider (or `"*"` fallback) in-process request concurrency limits. */
	setMaxInFlightRequests(limits: Record<string, number> | undefined): void {
		this.#providerSlots.setLimits(limits);
	}

	/**
	 * Acquire one FIFO concurrency slot for `providerId` when `maxInFlightRequests` is configured.
	 * Rejects immediately on abort without leaking slots.
	 */
	acquireProviderSlot(providerId: string, signal?: AbortSignal): Promise<() => void> {
		return this.#providerSlots.acquire(providerId, signal);
	}

	stream<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): AssistantMessageEventStream {
		return executeStream(this.#requestDeps, model, context, options);
	}

	complete<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): Promise<AssistantMessage> {
		return this.stream(model, context, options).result();
	}

	streamSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): AssistantMessageEventStream {
		return executeStreamSimple(this.#requestDeps, model, context, options);
	}

	completeSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): Promise<AssistantMessage> {
		return this.streamSimple(model, context, options).result();
	}

	streamDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): AssistantMessageEventStream {
		return executeStreamDeferred(this.#requestDeps, model, handle, options);
	}

	async fetchDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): Promise<AssistantMessage> {
		return this.streamDeferred(model, handle, options).result();
	}

	cancelDeferred(model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredCancelOptions): Promise<void> {
		return executeCancelDeferred(this.#requestDeps, model, handle, options);
	}

	generateImages(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ModelsImagesOptions,
	): Promise<AssistantImages> {
		return executeGenerateImages(this.#requestDeps, model, context, options);
	}

	classify(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ModelsClassifierOptions,
	): Promise<ClassifierResult> {
		return executeClassify(this.#requestDeps, model, context, options);
	}

	login(
		providerId: string,
		type: AuthType,
		interaction: AuthInteraction,
		options?: LoginOptions,
	): Promise<Credential> {
		const signal = operationSignal(interaction.signal);
		return this.#credentialQueue.enqueue(providerId, signal, async () => {
			const credential = await this.#models.login(providerId, type, { ...interaction, signal }, options);
			await this.#synchronizeCredentialState(providerId, "login", credential, signal);
			return credential;
		});
	}

	logout(providerId: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.#credentialQueue.enqueue(providerId, signal, async () => {
			await this.#models.logout(providerId, { signal });
			await this.#synchronizeCredentialState(providerId, "logout", undefined, signal);
		});
	}

	async refresh(options: ModelsRefreshOptions = {}): Promise<ModelsRefreshResult> {
		await this.#catalog.reloadConfig();
		if (options.providers) {
			for (const providerId of new Set(options.providers)) this.#catalog.recomposeProvider(providerId);
			this.#availability.syncCatalog();
		} else {
			this.#catalog.rebuildProviders();
			this.#availability.syncCatalog();
		}
		const refreshOptions = {
			...options,
			allowNetwork: options.allowNetwork ?? this.#modelNetworkEnabled,
		};
		// Published nycode-ai builds before ModelsStore returned void and accepted a provider ID.
		// The fallback keeps source-mode CLI tests working without rebuilding workspace dependencies.
		const result = ((await this.#models.refresh(refreshOptions)) as ModelsRefreshResult | undefined) ?? {
			aborted: refreshOptions.signal?.aborted ?? false,
			errors: new Map(),
		};
		const errors = new Map(result.errors);
		this.#availability.syncCatalog();
		if (options.providers) {
			await Promise.all(
				[...new Set(options.providers)].map(async (providerId) => {
					try {
						await this.#availability.refreshProvider(providerId, operationSignal(options.signal));
					} catch (error) {
						if (!options.signal?.aborted) {
							errors.set(providerId, error instanceof Error ? error : new Error(String(error)));
						}
					}
				}),
			);
		} else {
			try {
				await this.#availability.refreshAll(options.signal);
			} catch {
				// Availability errors are recorded by the latest pass; refreshed models remain usable.
			}
		}
		return { aborted: result.aborted || (options.signal?.aborted ?? false), errors };
	}

	registerNativeProvider(provider: Provider): void {
		const configuredStatus = this.#catalog.registerNativeProvider(provider);
		this.#availability.syncCatalog();
		this.#availability.markProvisionallyConfigured(
			provider.id,
			configuredStatus,
			provider.auth.oauth && !provider.auth.apiKey ? "oauth" : "api_key",
		);
		void this.refresh({ allowNetwork: false });
	}

	registerProvider(providerId: string, config: ProviderConfigInput): void {
		const { effective, configuredStatus } = this.#catalog.registerProvider(providerId, config);
		this.#availability.syncCatalog();
		this.#availability.markProvisionallyConfigured(
			providerId,
			configuredStatus,
			effective.oauth && !effective.apiKey ? "oauth" : "api_key",
		);
		void this.refresh({ allowNetwork: false });
	}

	unregisterProvider(providerId: string): void {
		this.#catalog.unregisterProvider(providerId);
		this.#availability.syncCatalog();
		void this.refresh({ allowNetwork: false });
	}

	/**
	 * Register a virtual model under `definition.provider`, which may also list physical models or
	 * several virtual models. Re-registering the same provider and id replaces the virtual model.
	 * Throws when the id belongs to a physical model of that provider.
	 */
	registerVirtualModel(definition: VirtualModelDefinition): void {
		const { provider: providerId, id } = definition;
		if (!providerId.trim() || !id.trim()) throw new Error("Virtual model provider and id must not be empty.");
		const existing = this.#models.getModel(providerId, id);
		if (existing && !isVirtualModel(existing)) {
			throw new Error(`Virtual model ${providerId}/${id} conflicts with a physical model.`);
		}
		this.#virtualModels.set(definition);
		if (!this.#catalog.recomposeProvider(providerId)) {
			this.#availability.markVirtualProviderConfigured(providerId);
		}
		this.#availability.syncCatalog();
		void this.refresh({ allowNetwork: false });
	}

	unregisterVirtualModel(providerId: string, id: string): void {
		if (!this.#virtualModels.delete(providerId, id)) return;
		this.#catalog.recomposeProvider(providerId);
		this.#availability.syncCatalog();
		void this.refresh({ allowNetwork: false });
	}

	/**
	 * Ask a virtual model's router for the model and thinking level of one request. The router must
	 * return a physical catalog model whose provider has credentials; the thinking level is clamped
	 * to that model. Throws when routing fails.
	 *
	 * `previous` reports the latest successful response in `messages`. A retry passes the failed
	 * response as `options.failed`; `messages` no longer contains it. `options.state` is the router
	 * state stored by the caller, which also stores the returned state.
	 */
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
	): Promise<ModelRoute> {
		return resolveVirtualModelRoute(
			this.#virtualModels,
			(providerId, modelId) => this.getPhysicalModel(providerId, modelId),
			(providerId) => this.hasConfiguredAuth(providerId),
			model,
			messages,
			options,
		);
	}

	/** A catalog chat model that is not virtual. */
	getPhysicalModel(providerId: string, modelId: string): Model<Api> | undefined {
		const model = this.#models.getModel(providerId, modelId);
		return model && !isVirtualModel(model) ? model : undefined;
	}
}
