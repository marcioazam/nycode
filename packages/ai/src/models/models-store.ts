import type { Credential } from "../auth/types.ts";
import type { AnyModel } from "../types/model-types.ts";
import { sha256Hex } from "../utils/ids/hash.ts";
import { stripTrailingSlashes } from "../utils/text/text.ts";

export interface ModelsStoreIdentityHint {
	/** Provider base URL or gateway origin. */
	readonly baseUrl?: string;
	/** Non-secret account or credential fingerprint (never a raw secret). */
	readonly credentialFingerprint?: string;
}

export type ModelsStoreIdentityInput = string | ModelsStoreIdentityHint;

export function computeModelsStoreIdentityHash(identityHint: ModelsStoreIdentityInput | undefined): string | undefined {
	if (identityHint === undefined) return undefined;
	if (typeof identityHint === "string") {
		const trimmed = identityHint.trim();
		return trimmed ? sha256Hex(`v1\0raw\0${trimmed}`) : undefined;
	}
	const normalizedBaseUrl = stripTrailingSlashes((identityHint.baseUrl ?? "").trim());
	const normalizedFingerprint = (identityHint.credentialFingerprint ?? "").trim();
	if (!normalizedBaseUrl && !normalizedFingerprint) {
		return undefined;
	}
	return sha256Hex(`v1\0${normalizedBaseUrl}\0${normalizedFingerprint}`);
}

export function createModelsStoreIdentityHint(
	baseUrl: string | undefined,
	credential: Credential | undefined,
): ModelsStoreIdentityHint | undefined {
	let credentialFingerprint: string | undefined;
	let effectiveBaseUrl = baseUrl;
	if (credential?.type === "oauth") {
		const gatewayConfig = (credential as Credential & { gatewayConfig?: { baseUrl?: unknown } }).gatewayConfig;
		if (!effectiveBaseUrl && typeof gatewayConfig?.baseUrl === "string" && gatewayConfig.baseUrl.trim()) {
			effectiveBaseUrl = gatewayConfig.baseUrl;
		}
		const stableParts = [
			credential.accountId ? `acct:${credential.accountId}` : undefined,
			credential.clientId ? `client:${credential.clientId}` : undefined,
			credential.enterpriseUrl ? `ent:${credential.enterpriseUrl}` : undefined,
		].filter((part): part is string => part !== undefined);
		if (stableParts.length > 0) {
			credentialFingerprint = `oauth:${stableParts.join("|")}`;
		} else if (credential.refresh) {
			credentialFingerprint = `oauth-refresh:${sha256Hex(credential.refresh).slice(0, 16)}`;
		} else {
			credentialFingerprint = `oauth-access:${sha256Hex(credential.access).slice(0, 16)}`;
		}
	} else if (credential?.type === "api_key") {
		const rawKeyMaterial =
			credential.key ??
			(credential.env
				? Object.entries(credential.env)
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([k, v]) => `${k}=${v}`)
						.join("&")
				: "");
		if (rawKeyMaterial) {
			credentialFingerprint = `api-key:${sha256Hex(rawKeyMaterial).slice(0, 16)}`;
		}
	}

	const normalizedBaseUrl = (effectiveBaseUrl ? stripTrailingSlashes(effectiveBaseUrl.trim()) : "") || undefined;
	if (!normalizedBaseUrl && !credentialFingerprint) {
		return undefined;
	}
	return {
		...(normalizedBaseUrl ? { baseUrl: normalizedBaseUrl } : {}),
		...(credentialFingerprint ? { credentialFingerprint } : {}),
	};
}

export interface ModelsStoreEntry {
	/** Persisted models of every type. */
	models: readonly AnyModel[];
	/** Unix timestamp from the remote catalog's Last-Modified header. */
	lastModified?: number;
	/** Unix timestamp of the last completed remote check. */
	checkedAt?: number;
	/**
	 * Opaque validator from the remote catalog's ETag header, stored verbatim
	 * (quotes included) and echoed back as If-None-Match.
	 */
	etag?: string;
	/** SHA-256 digest of the `(baseUrl, credentialFingerprint)` identity that produced this catalog. */
	identityHash?: string;
}

export interface ModelsStoreOperationOptions {
	signal?: AbortSignal;
	/** Optional `(baseUrl, credentialFingerprint)` hint; mismatches invalidate stale cached catalogs. */
	identityHint?: ModelsStoreIdentityInput;
}

/** Persistent model catalogs keyed by provider ID. */
export interface ModelsStore {
	read(providerId: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined>;
	write(providerId: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void>;
	delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void>;
}

export class InMemoryModelsStore implements ModelsStore {
	private readonly entries = new Map<string, ModelsStoreEntry>();

	async read(providerId: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined> {
		options?.signal?.throwIfAborted();
		const entry = this.entries.get(providerId);
		if (!entry) return undefined;
		if (options?.identityHint !== undefined) {
			const expectedHash = computeModelsStoreIdentityHash(options.identityHint);
			if (expectedHash !== undefined && entry.identityHash !== expectedHash) {
				return undefined;
			}
		}
		return structuredClone(entry);
	}

	async write(providerId: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		const cloned = structuredClone(entry);
		const identityHash = computeModelsStoreIdentityHash(options?.identityHint) ?? cloned.identityHash;
		if (identityHash !== undefined) {
			cloned.identityHash = identityHash;
		}
		this.entries.set(providerId, cloned);
	}

	async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.entries.delete(providerId);
	}
}
