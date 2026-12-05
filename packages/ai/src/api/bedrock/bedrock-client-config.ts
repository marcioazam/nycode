// Bedrock runtime client configuration: region, endpoint, credentials, proxy, headers and response observation.

import type { Agent as HttpsAgent } from "node:https";
import type { BedrockRuntimeClient, BedrockRuntimeClientConfig } from "@aws-sdk/client-bedrock-runtime";
import { type DefaultProviderInit, defaultProvider } from "@aws-sdk/credential-provider-node";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import type { BuildMiddleware, DeserializeMiddleware, HttpResponse, MetadataBearer } from "@smithy/types";
import { HttpProxyAgent } from "http-proxy-agent";
import { HttpsProxyAgent } from "https-proxy-agent";
import type { Model } from "../../types/model-types.ts";
import type { ProviderEnv, ProviderResponse } from "../../types/request-options.ts";
import { resolveHttpProxyUrlForTarget } from "../../utils/http/node-http-proxy.ts";
import { type ClientIdentity, getClientVersion } from "../../utils/identity.ts";
import { getProviderEnvValue } from "../../utils/provider-env.ts";
import type { BedrockOptions } from "./bedrock-options.ts";

/** The client config of one request, plus the setup failure the stream reports once it is open. */
type BedrockClientSetup = {
	config: BedrockRuntimeClientConfig;
	/** Thrown inside the stream's try, so the caller gets an error event, not an unhandled rejection. */
	setupError: unknown;
};

export function buildBedrockClientConfig(
	model: Model<"bedrock-converse-stream">,
	options: BedrockOptions,
): BedrockClientSetup {
	// A profile explicitly configured through nycode's auth flow (the `profile`
	// option or scoped `AWS_PROFILE` on the stored credential's env) must win
	// over ambient AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY. The SDK default
	// chain already prefers a configured profile over env keys, but only when
	// `credentials` is not set on the client config. See #6957.
	const optionsProfile = options.profile || options.env?.AWS_PROFILE;
	const profile = optionsProfile || getProviderEnvValue("AWS_PROFILE", options.env);
	const config: BedrockRuntimeClientConfig = {
		...(profile ? { profile } : {}),
		customUserAgent: bedrockUserAgent(options.identity),
	};
	const configuredRegion = getConfiguredBedrockRegion(options);
	const hasAmbientConfiguredProfile = Boolean(getProviderEnvValue("AWS_PROFILE"));
	const endpointRegion = getStandardBedrockEndpointRegion(model.baseUrl);
	const useExplicitEndpoint = shouldUseExplicitBedrockEndpoint(
		model.baseUrl,
		configuredRegion,
		hasAmbientConfiguredProfile,
	);

	// Only pin standard AWS Bedrock runtime endpoints when no region or ambient AWS_PROFILE is configured.
	// This preserves custom endpoints (VPC/proxy) from #3402 without forcing built-in
	// catalog defaults such as us-east-1 to override AWS_REGION/AWS_PROFILE.
	if (useExplicitEndpoint) {
		config.endpoint = model.baseUrl;
	}

	// Resolve bearer token for Bedrock API key auth.
	const skipAuth = getProviderEnvValue("AWS_BEDROCK_SKIP_AUTH", options.env) === "1";
	const bearerToken =
		options.bearerToken ||
		options.apiKey ||
		getProviderEnvValue("AWS_BEARER_TOKEN_BEDROCK", options.env) ||
		undefined;
	const useBearerToken = bearerToken !== undefined && !skipAuth;

	let setupError: unknown;
	// in Node.js/Bun environment only
	if (typeof process !== "undefined" && (process.versions?.node || process.versions?.bun)) {
		// Region resolution: ARN-embedded > explicit option > env vars > SDK default chain.
		// When the model ID is an inference profile ARN, extract the region from it.
		// This avoids conflicts with AWS_REGION set for other services.
		const arnRegion = model.id.match(/^arn:aws(?:-[a-z0-9-]+)?:bedrock:([a-z0-9-]+):/)?.[1];
		if (arnRegion) {
			config.region = arnRegion;
		} else if (configuredRegion) {
			config.region = configuredRegion;
		} else if (endpointRegion && useExplicitEndpoint) {
			config.region = endpointRegion;
		} else if (!hasAmbientConfiguredProfile) {
			config.region = "us-east-1";
		}

		// Support proxies that don't need authentication
		if (skipAuth) {
			config.credentials = {
				accessKeyId: "dummy-access-key",
				secretAccessKey: "dummy-secret-key",
			};
		}

		const credentials = getConfiguredBedrockCredentials(options.env);
		if (!skipAuth && credentials && !optionsProfile) {
			config.credentials = credentials;
		}

		let proxyUrl: URL | undefined;
		try {
			proxyUrl = resolveHttpProxyUrlForTarget(model.baseUrl, options.env);
			if (proxyUrl?.protocol.startsWith("socks")) {
				// http-proxy-agent and https-proxy-agent speak HTTP proxy only.
				throw new Error("Bedrock does not support SOCKS proxies; use an HTTP or HTTPS proxy URL.");
			}
		} catch (error) {
			// Rethrown inside the stream's try below: the caller gets an error event, not an unhandled rejection.
			setupError = error;
			proxyUrl = undefined;
		}
		if (proxyUrl) {
			// Bedrock runtime uses NodeHttp2Handler by default since v3.798.0, which is based
			// on `http2` module and has no support for http agent.
			// Use NodeHttpHandler to support HTTP(S) proxy agents.
			const requestHandler = new NodeHttpHandler({
				httpAgent: new HttpProxyAgent(proxyUrl),
				httpsAgent: new HttpsProxyAgent(proxyUrl) as unknown as HttpsAgent,
			});
			config.requestHandler = requestHandler;
			// The default credential chain builds its own SSO and SSO OIDC clients, which do
			// not inherit the Bedrock client's request handler (#12353). The SDK uses this
			// chain only when `credentials` is unset, so explicit keys keep their precedence.
			// Those are static (env keys, skip-auth dummies) and make no requests, so they
			// need no proxy.
			config.credentialDefaultProvider = (init: DefaultProviderInit) =>
				defaultProvider({ ...init, clientConfig: { ...init.clientConfig, requestHandler } });
		} else if (getProviderEnvValue("AWS_BEDROCK_FORCE_HTTP1", options.env) === "1") {
			// Some custom endpoints require HTTP/1.1 instead of HTTP/2
			config.requestHandler = new NodeHttpHandler();
		}
	} else {
		// Non-Node environment (browser): fall back to us-east-1 since
		// there's no config file resolution available.
		config.region =
			configuredRegion || (endpointRegion && useExplicitEndpoint ? endpointRegion : undefined) || "us-east-1";
	}

	if (useBearerToken) {
		config.token = { token: bearerToken };
		config.authSchemePreference = ["httpBearerAuth"];
	}

	return { config, setupError };
}

/**
 * Header keys that must never be overwritten by caller-supplied headers.
 * `host` and `x-amz-*` participate in the SigV4 canonical request; `authorization`
 * is owned by SigV4 or the bearer-token path (config.token + authSchemePreference).
 * Compared case-insensitively (caller key is lower-cased before lookup).
 */
const RESERVED_HEADER_EXACT = new Set(["authorization", "host"]);

function isReservedHeader(key: string): boolean {
	const lower = key.toLowerCase();
	return lower.startsWith("x-amz-") || RESERVED_HEADER_EXACT.has(lower);
}

/**
 * The client identity as AWS SDK user agent pairs. The SDK appends them to its own `User-Agent` and escapes characters
 * that are not valid in a user agent token, so the detailed form is reduced to name and version.
 */
function bedrockUserAgent(identity: ClientIdentity | undefined): string | [string, string?][] {
	const mode = identity?.userAgent ?? "detailed";
	if (typeof mode === "object") return mode.custom;
	return mode === "short" ? [["nycode"]] : [["nycode", getClientVersion(identity)]];
}

/**
 * Attach caller-supplied headers to the outgoing Bedrock request via a Smithy
 * `build`-step middleware. The `build` step runs after request serialisation but
 * before SigV4 signing, so injected headers are covered by the signature. Reserved
 * SigV4 / auth headers (`x-amz-*`, `authorization`, `host`) are silently skipped;
 * all other caller headers override any existing same-named header on the request.
 */
export function addCustomHeadersMiddleware(client: BedrockRuntimeClient, headers: Record<string, string>): void {
	const middleware: BuildMiddleware<object, MetadataBearer> = (next) => async (args) => {
		const request = args.request;
		if (request && typeof request === "object" && "headers" in request) {
			const requestHeaders = (request as { headers: Record<string, string> }).headers;
			for (const [key, value] of Object.entries(headers)) {
				if (isReservedHeader(key)) continue;
				// Header names are case-insensitive: an existing `content-type` must not stay beside a caller's `Content-Type`.
				const lower = key.toLowerCase();
				for (const existing of Object.keys(requestHeaders)) {
					if (existing.toLowerCase() === lower) delete requestHeaders[existing];
				}
				requestHeaders[key] = value;
			}
		}
		return next(args);
	};
	client.middlewareStack.add(middleware, { step: "build", name: "nycode-ai-custom-headers", priority: "low" });
}

function isSmithyHttpResponse(response: unknown): response is HttpResponse {
	if (!response || typeof response !== "object") return false;
	const candidate = response as Partial<HttpResponse>;
	return typeof candidate.statusCode === "number" && !!candidate.headers && typeof candidate.headers === "object";
}

function toProviderResponse(response: unknown): ProviderResponse | undefined {
	if (!isSmithyHttpResponse(response)) return undefined;
	return { status: response.statusCode, headers: { ...response.headers } };
}

/**
 * Bedrock's modeled `$metadata` only preserves selected HTTP metadata (for example
 * requestId), so custom gateway headers are otherwise lost before callers see
 * `onResponse`. Capture the raw Smithy HTTP response at the deserialize step,
 * after the SDK receives the response but before the event stream is consumed.
 */
export function addResponseHeadersMiddleware(
	client: BedrockRuntimeClient,
	onResponse: NonNullable<BedrockOptions["onResponse"]>,
	model: Model<"bedrock-converse-stream">,
	onObserved: () => void,
): void {
	const middleware: DeserializeMiddleware<object, MetadataBearer> = (next) => async (args) => {
		const result = await next(args);
		const providerResponse = toProviderResponse(result.response);
		if (providerResponse) {
			onObserved();
			await onResponse(providerResponse, model);
		}
		return result;
	};
	client.middlewareStack.add(middleware, { step: "deserialize", name: "nycode-ai-response-headers" });
}

function getConfiguredBedrockRegion(options: BedrockOptions): string | undefined {
	return (
		options.region ||
		getProviderEnvValue("AWS_REGION", options.env) ||
		getProviderEnvValue("AWS_DEFAULT_REGION", options.env) ||
		undefined
	);
}

function getConfiguredBedrockCredentials(env?: ProviderEnv): BedrockRuntimeClientConfig["credentials"] | undefined {
	const accessKeyId = getProviderEnvValue("AWS_ACCESS_KEY_ID", env);
	const secretAccessKey = getProviderEnvValue("AWS_SECRET_ACCESS_KEY", env);
	if (!accessKeyId || !secretAccessKey) {
		return undefined;
	}
	const sessionToken = getProviderEnvValue("AWS_SESSION_TOKEN", env);
	return {
		accessKeyId,
		secretAccessKey,
		...(sessionToken ? { sessionToken } : {}),
	};
}

function getStandardBedrockEndpointRegion(baseUrl: string | undefined): string | undefined {
	if (!baseUrl) {
		return undefined;
	}

	try {
		const { hostname } = new URL(baseUrl);
		const match = hostname.toLowerCase().match(/^bedrock-runtime(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?$/);
		return match?.[1];
	} catch {
		return undefined;
	}
}

function shouldUseExplicitBedrockEndpoint(
	baseUrl: string,
	configuredRegion: string | undefined,
	hasAmbientConfiguredProfile: boolean,
): boolean {
	const endpointRegion = getStandardBedrockEndpointRegion(baseUrl);
	if (!endpointRegion) {
		return true;
	}

	return !configuredRegion && !hasAmbientConfiguredProfile;
}

export function isGovCloudBedrockTarget(model: Model<"bedrock-converse-stream">, options: BedrockOptions): boolean {
	const region = getConfiguredBedrockRegion(options);
	if (region?.toLowerCase().startsWith("us-gov-")) {
		return true;
	}

	const modelId = model.id.toLowerCase();
	return modelId.startsWith("us-gov.") || modelId.startsWith("arn:aws-us-gov:");
}
