import { type AuthResolutionOverrides, ModelsError, recoverProviderAuthOnUnauthorized } from "../auth/resolve.ts";
import type { AuthContext, AuthResult, CredentialStore } from "../auth/types.ts";
import type { AnyModel } from "../types/model-types.ts";
import type { ProviderHeaders, ProviderRequestOptions } from "../types/request-options.ts";
import { type ClientIdentity, getOpenCodeSessionHeaders, mergeClientIdentity } from "../utils/identity.ts";
import type { ModelsRequestTransforms, Provider } from "./provider-contract.ts";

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

/** What `applyAuth` needs from the owning `Models` collection. */
export interface RequestAuthDeps {
	requireProvider(model: AnyModel): Provider;
	getProvider(id: string): Provider | undefined;
	getAuth(model: AnyModel, overrides?: AuthResolutionOverrides): Promise<AuthResult | undefined>;
	readonly credentials: CredentialStore;
	readonly authContext: AuthContext;
	readonly identity: ClientIdentity | undefined;
}

export async function applyAuth<
	TModel extends AnyModel,
	TOptions extends ProviderRequestOptions<TModel> & ModelsRequestTransforms,
>(
	deps: RequestAuthDeps,
	model: TModel,
	options: TOptions | undefined,
): Promise<{
	requestModel: TModel;
	requestOptions: Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;
}> {
	deps.requireProvider(model);
	const resolution = await deps.getAuth(model, {
		apiKey: options?.apiKey,
		env: options?.env,
		signal: options?.signal,
	});
	if (!resolution) {
		throw new ModelsError("auth", `Provider is not configured: ${model.provider}`);
	}
	const auth = resolution.auth;

	// Explicit request options win per-field; the Models-only transform runs last.
	const apiKey = options?.apiKey ?? auth.apiKey;
	const requestModel: TModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;
	const sessionId =
		options && "sessionId" in options && typeof options.sessionId === "string" ? options.sessionId : undefined;
	let headers = mergeHeaders(
		mergeHeaders(getOpenCodeSessionHeaders(requestModel, sessionId), auth.headers),
		options?.headers,
	);
	if (options?.transformHeaders) headers = await options.transformHeaders(headers ?? {});
	const env = resolution.env || options?.env ? { ...(resolution.env ?? {}), ...(options?.env ?? {}) } : undefined;
	const identity = mergeClientIdentity(deps.identity, options?.identity);
	let currentApiKey = apiKey;
	let currentAuthorizationHeader = headers?.Authorization ?? headers?.authorization ?? undefined;
	const onUnauthorized =
		options?.onUnauthorized ??
		(options?.apiKey !== undefined
			? undefined
			: async (retrySignal?: AbortSignal) => {
					const provider = deps.getProvider(model.provider);
					if (!provider) return undefined;
					const recovered = await recoverProviderAuthOnUnauthorized(provider, deps.credentials, deps.authContext, {
						failedApiKey: currentApiKey,
						failedAuthorizationHeader: currentAuthorizationHeader,
						env: options?.env,
						signal: retrySignal ?? options?.signal,
					});
					if (!recovered) return undefined;
					const nextApiKey = recovered.auth.apiKey;
					const nextModel: TModel = recovered.auth.baseUrl
						? { ...model, baseUrl: recovered.auth.baseUrl }
						: requestModel;
					let nextHeaders = mergeHeaders(
						mergeHeaders(getOpenCodeSessionHeaders(nextModel, sessionId), recovered.auth.headers),
						options?.headers,
					);
					if (options?.transformHeaders) {
						nextHeaders = await options.transformHeaders(nextHeaders ?? {});
					}
					currentApiKey = nextApiKey;
					currentAuthorizationHeader = nextHeaders?.Authorization ?? nextHeaders?.authorization ?? undefined;
					return {
						apiKey: nextApiKey,
						headers: nextHeaders,
						baseUrl: recovered.auth.baseUrl,
					};
				});
	const { transformHeaders: _transformHeaders, ...providerOptions } = options ?? {};
	const requestOptions = {
		...providerOptions,
		apiKey,
		headers,
		env,
		...(identity === undefined ? {} : { identity }),
		...(onUnauthorized === undefined ? {} : { onUnauthorized }),
	} as Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;

	return { requestModel, requestOptions };
}
