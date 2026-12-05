import type { ProviderEnv } from "../types/request-options.ts";
import { operationSignal, raceWithAbortSignal } from "../utils/abort/abort.ts";
import { ModelsError } from "../utils/errors/models-error.ts";

export { ModelsError, type ModelsErrorCode } from "../utils/errors/models-error.ts";

import type {
	ApiKeyAuth,
	ApiKeyCredential,
	AuthContext,
	AuthResult,
	Credential,
	CredentialStore,
	OAuthAuth,
	OAuthCredential,
	ProviderAuth,
} from "./types.ts";

export interface AuthResolutionOverrides {
	apiKey?: string;
	env?: ProviderEnv;
	/** Require this much remaining OAuth-token validity; defaults to five minutes. */
	minOAuthValidityMs?: number;
	signal?: AbortSignal;
}

/**
 * Auth resolution shared by all operations in a `Models` collection.
 * A stored credential owns the provider: ambient/env is consulted only when
 * nothing is stored. No silent env fallback after a failed refresh or for a
 * credential type without a matching handler.
 */
export function resolveProviderAuth(
	provider: { id: string; auth: ProviderAuth },
	credentials: CredentialStore,
	authContext: AuthContext,
	overrides?: AuthResolutionOverrides,
): Promise<AuthResult | undefined> {
	const signal = operationSignal(overrides?.signal);
	return raceWithAbortSignal(
		resolveProviderAuthWithSignal(provider, credentials, authContext, overrides, signal),
		signal,
	);
}

async function resolveProviderAuthWithSignal(
	provider: { id: string; auth: ProviderAuth },
	credentials: CredentialStore,
	authContext: AuthContext,
	overrides: AuthResolutionOverrides | undefined,
	signal: AbortSignal,
): Promise<AuthResult | undefined> {
	signal.throwIfAborted();
	const requestAuthContext = overrides?.env ? overlayEnvAuthContext(authContext, overrides.env) : authContext;

	if (overrides?.apiKey !== undefined && provider.auth.apiKey) {
		return resolveApiKey(
			requestAuthContext,
			provider.auth.apiKey,
			provider.id,
			{
				type: "api_key",
				key: overrides.apiKey,
				...(overrides.env === undefined ? {} : { env: overrides.env }),
			},
			signal,
		);
	}

	const stored = await readCredential(credentials, provider.id, signal);
	if (stored) {
		if (stored.type === "oauth" && provider.auth.oauth) {
			return resolveStoredOAuth(
				credentials,
				provider.id,
				provider.auth.oauth,
				stored,
				signal,
				overrides?.minOAuthValidityMs,
			);
		}
		if (stored.type === "api_key" && provider.auth.apiKey) {
			const credential = overrides?.env ? { ...stored, env: { ...stored.env, ...overrides.env } } : stored;
			return resolveApiKey(requestAuthContext, provider.auth.apiKey, provider.id, credential, signal);
		}
		return undefined;
	}

	// Ambient (env vars, AWS profiles, ADC files).
	return provider.auth.apiKey
		? resolveApiKey(requestAuthContext, provider.auth.apiKey, provider.id, undefined, signal)
		: undefined;
}

function overlayEnvAuthContext(base: AuthContext, env: ProviderEnv): AuthContext {
	return {
		env: async (name) => (Object.hasOwn(env, name) && env[name] !== undefined ? env[name] : await base.env(name)),
		fileExists: (path) => base.fileExists(path),
	};
}

const DEFAULT_OAUTH_MINIMUM_VALIDITY_MS = 5 * 60 * 1000;
const DEFAULT_OAUTH_REFRESH_TIMEOUT_MS = 15_000;
const TERMINAL_OAUTH_GRANT_PATTERN =
	/invalid_grant|refresh_token_expired|refresh_token_reused|refresh_token_invalidated|token refresh unauthorized|session expired|refresh token revoked/i;

const terminalInvalidGrantSnapshots = new WeakMap<CredentialStore, Map<string, string>>();

function oauthCredentialSnapshot(credential: OAuthCredential): string {
	return `${credential.access}\0${credential.refresh}`;
}

function getTerminalGrantSnapshot(credentials: CredentialStore, providerId: string): string | undefined {
	return terminalInvalidGrantSnapshots.get(credentials)?.get(providerId);
}

function setTerminalGrantSnapshot(credentials: CredentialStore, providerId: string, snapshot: string): void {
	let byProvider = terminalInvalidGrantSnapshots.get(credentials);
	if (!byProvider) {
		byProvider = new Map<string, string>();
		terminalInvalidGrantSnapshots.set(credentials, byProvider);
	}
	byProvider.set(providerId, snapshot);
}

function clearTerminalGrantSnapshotIfChanged(
	credentials: CredentialStore,
	providerId: string,
	snapshot: string,
): boolean {
	const existing = getTerminalGrantSnapshot(credentials, providerId);
	if (existing === undefined) return false;
	if (existing === snapshot) return true;
	terminalInvalidGrantSnapshots.get(credentials)?.delete(providerId);
	return false;
}

export function isTerminalOAuthRefreshError(error: unknown): boolean {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
		if (TERMINAL_OAUTH_GRANT_PATTERN.test(current.message)) {
			return true;
		}
		current = current.cause;
	}
	return false;
}

export interface UnauthorizedRecoveryOptions {
	/** Access token or API key used on the request that returned HTTP 401. */
	readonly failedApiKey?: string;
	/** Authorization header value used on the request that returned HTTP 401, when `apiKey` is header-carried. */
	readonly failedAuthorizationHeader?: string;
	readonly env?: ProviderEnv;
	readonly signal?: AbortSignal;
}

function extractBearerToken(headerValue: string | undefined): string | undefined {
	if (!headerValue) return undefined;
	// No `\s+(.+)$` regex: its overlapping quantifiers backtrack quadratically on long whitespace runs.
	if (!/^bearer\s/i.test(headerValue)) return undefined;
	const token = headerValue.slice(6).trim();
	return token && !/[\r\n]/.test(token) ? token : undefined;
}

/**
 * Reactive 1-shot recovery after an HTTP 401 response:
 * 1. Reload stored credentials first so a token already rotated by another process is reused immediately.
 * 2. If the stored OAuth token is unchanged (or expired), refresh it under the credential-store lock.
 * 3. Cache terminal `invalid_grant` failures against that credential snapshot so dead tokens never loop.
 */
export function recoverProviderAuthOnUnauthorized(
	provider: { id: string; auth: ProviderAuth },
	credentials: CredentialStore,
	authContext: AuthContext,
	options?: UnauthorizedRecoveryOptions,
): Promise<AuthResult | undefined> {
	const signal = operationSignal(options?.signal);
	return raceWithAbortSignal(
		recoverProviderAuthOnUnauthorizedWithSignal(provider, credentials, authContext, options, signal),
		signal,
	);
}

async function recoverProviderAuthOnUnauthorizedWithSignal(
	provider: { id: string; auth: ProviderAuth },
	credentials: CredentialStore,
	authContext: AuthContext,
	options: UnauthorizedRecoveryOptions | undefined,
	signal: AbortSignal,
): Promise<AuthResult | undefined> {
	signal.throwIfAborted();
	const failedToken = options?.failedApiKey ?? extractBearerToken(options?.failedAuthorizationHeader);
	const stored = await readCredential(credentials, provider.id, signal);
	if (!stored) {
		return undefined;
	}

	if (stored.type === "oauth" && provider.auth.oauth) {
		const oauth = provider.auth.oauth;
		const snapshot = oauthCredentialSnapshot(stored);
		if (clearTerminalGrantSnapshotIfChanged(credentials, provider.id, snapshot)) {
			return undefined;
		}

		// Step 1: Reload check — another process may already have rotated the OAuth credential.
		if (failedToken !== undefined && stored.access !== failedToken && Date.now() < stored.expires) {
			try {
				return { auth: await oauth.toAuth(stored), source: "OAuth" };
			} catch (error) {
				throw new ModelsError("oauth", `OAuth auth derivation failed for ${provider.id}`, { cause: error });
			}
		}

		// Step 2: Refresh under the credential-store lock if still unchanged or expired.
		let refreshed: OAuthCredential | undefined;
		try {
			refreshed = await refreshStoredOAuthCredential(
				credentials,
				provider.id,
				oauth,
				(current) => failedToken === undefined || current.access === failedToken || Date.now() >= current.expires,
				signal,
			);
		} catch (error) {
			if (isTerminalOAuthRefreshError(error)) {
				return undefined;
			}
			throw error;
		}
		if (!refreshed) return undefined;
		try {
			return { auth: await oauth.toAuth(refreshed), source: "OAuth" };
		} catch (error) {
			throw new ModelsError("oauth", `OAuth auth derivation failed for ${provider.id}`, { cause: error });
		}
	}

	if (stored.type === "api_key" && provider.auth.apiKey) {
		if (failedToken !== undefined && stored.key !== failedToken) {
			const requestAuthContext = options?.env ? overlayEnvAuthContext(authContext, options.env) : authContext;
			const credential = options?.env ? { ...stored, env: { ...stored.env, ...options.env } } : stored;
			return resolveApiKey(requestAuthContext, provider.auth.apiKey, provider.id, credential, signal);
		}
	}

	return undefined;
}

/**
 * Refresh a stored OAuth credential under the credential-store lock and persist
 * the result before the lock is released. `needsRefresh` is re-checked under
 * the lock, so concurrent callers and processes refresh only once.
 *
 * `signal` cancels only the wait for the lock. Once a refresh starts, the
 * provider may already have rotated the refresh token, so the refresh and its
 * persistence ignore `signal` and are bounded only by a timeout. Otherwise a
 * cancelled caller could discard the only valid refresh token. Callers that
 * must return promptly on cancellation race this promise with their signal.
 *
 * Resolves with the stored OAuth credential after the operation, or undefined
 * when the provider no longer has an OAuth credential.
 */
export async function refreshStoredOAuthCredential(
	credentials: CredentialStore,
	providerId: string,
	oauth: OAuthAuth,
	needsRefresh: (credential: OAuthCredential) => boolean,
	signal: AbortSignal,
): Promise<OAuthCredential | undefined> {
	let post: Credential | undefined;
	const lockWait = new AbortController();
	const cancelLockWait = () => lockWait.abort(signal.reason);
	signal.addEventListener("abort", cancelLockWait, { once: true });
	if (signal.aborted) cancelLockWait();
	try {
		post = await credentials.modify(
			providerId,
			async (current) => {
				signal.removeEventListener("abort", cancelLockWait);
				signal.throwIfAborted();
				if (current?.type !== "oauth") return undefined; // logged out meanwhile
				const snapshot = oauthCredentialSnapshot(current);
				if (clearTerminalGrantSnapshotIfChanged(credentials, providerId, snapshot)) {
					throw new ModelsError(
						"oauth",
						`OAuth refresh previously failed with terminal invalid_grant for ${providerId}`,
					);
				}
				if (!needsRefresh(current)) return undefined; // another process/request refreshed
				try {
					const updated = await oauth.refresh(current, AbortSignal.timeout(DEFAULT_OAUTH_REFRESH_TIMEOUT_MS));
					terminalInvalidGrantSnapshots.get(credentials)?.delete(providerId);
					return updated;
				} catch (error) {
					if (isTerminalOAuthRefreshError(error)) {
						setTerminalGrantSnapshot(credentials, providerId, snapshot);
					}
					throw new ModelsError("oauth", `OAuth refresh failed for ${providerId}`, { cause: error });
				}
			},
			{ signal: lockWait.signal },
		);
	} catch (error) {
		if (error instanceof ModelsError) throw error;
		signal.throwIfAborted();
		throw new ModelsError("auth", `Credential store modify failed for ${providerId}`, { cause: error });
	} finally {
		signal.removeEventListener("abort", cancelLockWait);
	}
	return post?.type === "oauth" ? post : undefined;
}

/**
 * OAuth resolution with double-checked locking: tokens with less than five
 * minutes remaining are refreshed through `refreshStoredOAuthCredential`.
 */
async function resolveStoredOAuth(
	credentials: CredentialStore,
	providerId: string,
	oauth: OAuthAuth,
	stored: OAuthCredential,
	signal: AbortSignal,
	minOAuthValidityMs?: number,
): Promise<AuthResult | undefined> {
	const minimumValidityMs = Math.max(DEFAULT_OAUTH_MINIMUM_VALIDITY_MS, minOAuthValidityMs ?? 0);
	const expiresSoon = (credential: OAuthCredential) => Date.now() + minimumValidityMs >= credential.expires;
	let credential = stored;

	if (expiresSoon(credential)) {
		// Optimistic check said expired; the authoritative check runs under the lock.
		const post = await refreshStoredOAuthCredential(credentials, providerId, oauth, expiresSoon, signal);
		if (!post) return undefined; // logged out meanwhile
		credential = post;
		// The normal five-minute window triggers a refresh but does not impose a
		// provider contract. Explicit callers (such as bearer-token export) do
		// require the requested minimum after the refresh.
		if (minOAuthValidityMs !== undefined && expiresSoon(credential)) {
			throw new ModelsError("oauth", `OAuth refresh returned a token that expires too soon for ${providerId}`);
		}
	}

	try {
		return { auth: await oauth.toAuth(credential), source: "OAuth" };
	} catch (error) {
		throw new ModelsError("oauth", `OAuth auth derivation failed for ${providerId}`, { cause: error });
	}
}

async function resolveApiKey(
	authContext: AuthContext,
	apiKey: ApiKeyAuth,
	providerId: string,
	credential: ApiKeyCredential | undefined,
	signal: AbortSignal,
): Promise<AuthResult | undefined> {
	try {
		return await apiKey.resolve({
			ctx: authContext,
			...(credential === undefined ? {} : { credential }),
			signal,
		});
	} catch (error) {
		throw new ModelsError("auth", `API key auth failed for provider ${providerId}`, { cause: error });
	}
}

async function readCredential(
	credentials: CredentialStore,
	providerId: string,
	signal: AbortSignal,
): Promise<Credential | undefined> {
	try {
		return await credentials.read(providerId, { signal });
	} catch (error) {
		throw new ModelsError("auth", `Credential store read failed for ${providerId}`, { cause: error });
	}
}
