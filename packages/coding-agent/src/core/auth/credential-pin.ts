import { createHash } from "node:crypto";
import type { Credential } from "@nycode/ai";
import type { SessionEntry } from "../session/session-manager.ts";

export const CREDENTIAL_PIN_ENTRY = "nycode.credential-pin";

export interface CredentialPinData {
	provider: string;
	hash: string;
}

/**
 * Compute a short non-reversible SHA-256 affinity pin for `credential` so a resumed
 * session can select the exact same account in a multi-credential pool and preserve
 * org/account-scoped provider prompt caches without storing secrets in session JSONL.
 */
export function credentialPinHash(providerId: string, credential: Credential): string {
	const identity =
		credential.type === "api_key"
			? `${credential.key ?? ""}|${JSON.stringify(credential.env ?? {})}`
			: `${credential.refresh || credential.access}`;
	return createHash("sha256").update(`${providerId}:${credential.type}:${identity}`).digest("hex").slice(0, 16);
}

/** Read the latest persisted credential pin hash per provider on `branch`. */
export function getBranchCredentialPins(branch: readonly SessionEntry[]): Map<string, string> {
	const pins = new Map<string, string>();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== CREDENTIAL_PIN_ENTRY) continue;
		const data = entry.data as Partial<CredentialPinData> | undefined;
		if (data && typeof data.provider === "string" && typeof data.hash === "string" && data.hash.length > 0) {
			pins.set(data.provider, data.hash);
		}
	}
	return pins;
}
