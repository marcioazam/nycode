import {
	type AnyModel,
	getModelType,
	isModelType,
	type ModelsStoreEntry,
	type ModelType,
	type Provider,
	type RefreshModelsContext,
} from "@nycode/ai";
import { VERSION } from "../../config.ts";
import { fetchWithRetry } from "../../management-http/fetch-with-retry.ts";
import { getNycodeUserAgent } from "../../management-http/nycode-user-agent.ts";

const REMOTE_CATALOG_ATTEMPT_TIMEOUT_MS = 4_000;
export const REMOTE_CATALOG_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;
/**
 * Model types this client can consume. Sent as `?types=` so the catalog server
 * returns the full-type shard instead of the chat-only one served to clients
 * that predate model types. A server that ignores the parameter still returns
 * the chat-only shard, which this client handles unchanged.
 */
export const REMOTE_CATALOG_MODEL_TYPES: readonly ModelType[] = ["chat", "image", "classifier"];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
	return isFiniteNumber(value) && value > 0;
}

function isValidCost(value: unknown): boolean {
	if (!isPlainRecord(value)) return false;
	return (
		isFiniteNumber(value.input) &&
		isFiniteNumber(value.output) &&
		isFiniteNumber(value.cacheRead) &&
		isFiniteNumber(value.cacheWrite)
	);
}

function isValidHeaders(value: unknown): boolean {
	if (value === undefined) return true;
	if (!isPlainRecord(value)) return false;
	return Object.values(value).every((entry) => typeof entry === "string");
}

function isValidCatalogModel(entry: unknown): entry is Record<string, unknown> {
	if (!isPlainRecord(entry)) return false;
	const record = entry;
	if (
		typeof record.id !== "string" ||
		record.id.length === 0 ||
		typeof record.name !== "string" ||
		typeof record.api !== "string" ||
		record.api.length === 0 ||
		typeof record.baseUrl !== "string" ||
		record.baseUrl.trim().length === 0 ||
		!Array.isArray(record.input) ||
		!record.input.every((item) => typeof item === "string") ||
		!isValidCost(record.cost) ||
		!isValidHeaders(record.headers)
	) {
		return false;
	}
	if (
		record.type !== undefined &&
		(typeof record.type !== "string" || !REMOTE_CATALOG_MODEL_TYPES.includes(record.type as ModelType))
	) {
		return false;
	}
	const candidate = record as unknown as AnyModel;
	if (isModelType(candidate, "chat")) {
		return (
			typeof record.reasoning === "boolean" &&
			isPositiveFiniteNumber(record.contextWindow) &&
			isPositiveFiniteNumber(record.maxTokens)
		);
	}
	if (isModelType(candidate, "image")) {
		return Array.isArray(record.output) && record.output.every((item) => typeof item === "string");
	}
	if (isModelType(candidate, "classifier")) {
		return isPositiveFiniteNumber(record.contextWindow);
	}
	return false;
}

function mergeModels<TModel extends AnyModel>(baseline: readonly TModel[], dynamic: readonly TModel[]): TModel[] {
	const merged = new Map<string, TModel>();
	for (const model of [...baseline, ...dynamic]) merged.set(`${getModelType(model)}\0${model.id}`, model);
	return [...merged.values()];
}

function parseCatalog(providerId: string, value: unknown): AnyModel[] {
	const entries = Array.isArray(value)
		? value
		: typeof value === "object" && value !== null && "models" in value && Array.isArray(value.models)
			? value.models
			: typeof value === "object" && value !== null
				? Object.values(value)
				: undefined;
	if (!entries) throw new Error(`Invalid model catalog for provider "${providerId}"`);
	return entries.filter(isValidCatalogModel).map((model) => ({ ...model, provider: providerId }) as AnyModel);
}

/** Read a successful catalog response. A missing or invalid Last-Modified header is 0. */
async function readCatalog(
	providerId: string,
	response: Response,
): Promise<{ models: AnyModel[]; lastModified: number; etag?: string }> {
	const lastModified = Date.parse(response.headers.get("last-modified") ?? "");
	const etag = response.headers.get("etag") ?? undefined;
	return {
		models: parseCatalog(providerId, await response.json()),
		lastModified: Number.isNaN(lastModified) ? 0 : lastModified,
		...(etag !== undefined ? { etag } : {}),
	};
}

/** Whether a remote catalog is newer than the model data shipped with Nycode. */
function isNewer(lastModified: number | undefined, localGeneratedAt: number | undefined): boolean {
	return localGeneratedAt === undefined || (lastModified !== undefined && lastModified > localGeneratedAt);
}

function remoteModels(entry: ModelsStoreEntry | undefined, localGeneratedAt: number | undefined): readonly AnyModel[] {
	return entry && isNewer(entry.lastModified, localGeneratedAt) ? entry.models : [];
}

/**
 * Request one provider's catalog from the configured catalog server. The User-Agent carries this Nycode's
 * version, and the server may serve the newest catalog published for a minimum version at or below it (see
 * `scripts/model-catalog/model-catalog-minimum-version.mjs` and `selectModelCatalog()` in
 * `scripts/model-catalog/model-catalog-protocol.ts`). So a client receives catalogs published after its release,
 * and those catalogs must work with this client's code.
 */
function requestCatalog(
	providerId: string,
	catalogBaseUrl: string,
	signal: AbortSignal,
	validator?: string,
): Promise<Response> {
	const url = new URL(`/api/models/providers/${encodeURIComponent(providerId)}`, catalogBaseUrl);
	url.searchParams.set("types", REMOTE_CATALOG_MODEL_TYPES.join(","));
	return fetchWithRetry(
		url,
		{
			headers: {
				accept: "application/json",
				"User-Agent": getNycodeUserAgent(VERSION),
				...(validator ? { "if-none-match": validator } : {}),
			},
			signal,
		},
		{ attemptTimeoutMs: REMOTE_CATALOG_ATTEMPT_TIMEOUT_MS },
	);
}

/** Replaces the catalog with a credential-specific model list. */
export type PersonalizeCatalog = (
	catalog: readonly AnyModel[],
	context: RefreshModelsContext,
) => Promise<readonly AnyModel[]>;

/**
 * Add a persisted catalog overlay, fetched from `catalogBaseUrl`, to a static built-in provider. Without a
 * `catalogBaseUrl` there is no catalog server: the provider keeps its built-in models and makes no request.
 */
export function withRemoteCatalog(
	provider: Provider,
	catalogBaseUrl: string | undefined,
	localGeneratedAt?: number,
): Provider {
	if (catalogBaseUrl === undefined) return provider;
	let dynamicModels: readonly AnyModel[] = [];

	return {
		...provider,
		getModels: () =>
			mergeModels(
				provider.getModels(),
				dynamicModels.filter((model) => isModelType(model, "chat")),
			),
		getAllModels: () => mergeModels(provider.getAllModels?.() ?? provider.getModels(), dynamicModels),
		// The catalog server is not the provider, so a stale provider login must not block or fail its refresh.
		refreshModelsAuth: "configured",
		refreshModels: async (context) => {
			const stored = context.stored;
			const restored = remoteModels(stored, localGeneratedAt).filter((model) => model.provider === provider.id);
			if (
				!(await context.publish({
					update: () => {
						dynamicModels = restored;
					},
				}))
			) {
				return;
			}
			if (!context.allowNetwork || context.signal.aborted) return;
			// Skip the request if the catalog server was checked less than REMOTE_CATALOG_REFRESH_INTERVAL_MS ago.
			// An entry without lastModified (saved by an older Nycode, or after a failed first request) is
			// always refetched: remoteModels() ignores it, so waiting would leave the overlay empty.
			if (
				!context.force &&
				stored?.checkedAt !== undefined &&
				stored.lastModified !== undefined &&
				Date.now() - stored.checkedAt < REMOTE_CATALOG_REFRESH_INTERVAL_MS
			) {
				return;
			}

			// Only revalidate when a cached body backs the validator, so a 304 can never
			// leave the overlay empty.
			const validator = stored && stored.models.length > 0 ? stored.etag : undefined;
			const response = await requestCatalog(provider.id, catalogBaseUrl, context.signal, validator);
			if (context.signal.aborted) return;
			const checkedAt = Date.now();
			// Unchanged: dynamicModels already holds the stored overlay, so only the
			// freshness window moves.
			if (response.status === 304 && stored) {
				await context.publish({ persist: { ...stored, checkedAt } });
				return;
			}
			if (response.status === 404 || response.status === 501) {
				await context.publish({
					persist: {
						models: [],
						checkedAt,
						lastModified: 0,
					},
					update: () => {
						dynamicModels = [];
					},
				});
				return;
			}
			if (!response.ok) {
				// Transient failure: the cached body and its validator stay valid, so keep the
				// etag and let the next refresh revalidate instead of downloading the catalog.
				await context.publish({ persist: { ...(stored ?? { models: [] }), checkedAt } });
				throw new Error(`Model catalog request failed for ${provider.id}: ${response.status}`);
			}
			const catalog = await readCatalog(provider.id, response);
			if (context.signal.aborted) return;
			const entry: ModelsStoreEntry = { ...catalog, checkedAt };
			const published = remoteModels(entry, localGeneratedAt);
			await context.publish({
				persist: entry,
				update: () => {
					dynamicModels = published;
				},
			});
		},
	};
}

/**
 * Rewrite a saved OpenRouter list from nycode 1.7.0 or older, where `openrouter-images` meant the chat
 * completions image API, to `openrouter-chat-images`. `openrouter-images` now means `POST /images`,
 * so a stale list would send chat-only image models there until the next network refresh, which
 * print mode never runs. A list saved after the rename always holds `openrouter-chat-images` models,
 * so a list with image models but none of those is old. Remove once `MINIMUM_PI_VERSION` passes 1.7.x.
 */
function migrateOpenRouterChatImageApi(models: readonly AnyModel[]): readonly AnyModel[] {
	if (!models.some((model) => model.api === "openrouter-images")) return models;
	if (models.some((model) => model.api === "openrouter-chat-images")) return models;
	return models.map((model) =>
		model.api === "openrouter-images" ? { ...model, api: "openrouter-chat-images" } : model,
	);
}

/**
 * Like `withRemoteCatalog`, but on each network refresh the catalog (built-in models plus a newer
 * remote catalog, when a catalog server is configured) is passed through `personalize` and the result is saved. The saved entry holds
 * the personalized list, not the remote catalog, and replaces the catalog, including offline.
 * The refresh interval and etag revalidation are skipped. An empty list (nothing saved yet, or an
 * empty catalog saved by an older Nycode after a failed or missing remote catalog) falls back to the
 * built-in models.
 */
export function withPersonalizedCatalog(
	provider: Provider,
	personalize: PersonalizeCatalog,
	catalogBaseUrl: string | undefined,
	localGeneratedAt?: number,
): Provider {
	let personalModels: readonly AnyModel[] = [];
	const builtinModels = (): readonly AnyModel[] => provider.getAllModels?.() ?? provider.getModels();
	const getAllModels = (): readonly AnyModel[] => (personalModels.length > 0 ? personalModels : builtinModels());

	return {
		...provider,
		getModels: () => getAllModels().filter((model) => isModelType(model, "chat")),
		getAllModels,
		refreshModels: async (context) => {
			const restored = migrateOpenRouterChatImageApi(
				(context.stored?.models ?? []).filter((model) => model.provider === provider.id),
			);
			if (
				!(await context.publish({
					update: () => {
						personalModels = restored;
					},
				}))
			) {
				return;
			}
			if (!context.allowNetwork || context.signal.aborted) return;

			let remote: readonly AnyModel[] = [];
			if (catalogBaseUrl !== undefined) {
				const response = await requestCatalog(provider.id, catalogBaseUrl, context.signal);
				if (context.signal.aborted) return;
				if (response.status !== 404 && response.status !== 501) {
					if (!response.ok) throw new Error(`Model catalog request failed for ${provider.id}: ${response.status}`);
					const catalog = await readCatalog(provider.id, response);
					if (isNewer(catalog.lastModified, localGeneratedAt))
						remote = migrateOpenRouterChatImageApi(catalog.models);
				}
			}
			const personalized = await personalize(mergeModels(builtinModels(), remote), context);
			if (context.signal.aborted) return;
			await context.publish({
				persist: { models: personalized, checkedAt: Date.now() },
				update: () => {
					personalModels = personalized;
				},
			});
		},
	};
}
