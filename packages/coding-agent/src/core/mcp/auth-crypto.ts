// Opt-in encryption at rest for mcp-auth.json: with NYCODE_MCP_AUTH_KEY (32 bytes, base64) set, the store is written as
// an AES-256-GCM envelope (12-byte IV, auth tag, the file path as associated data) and a tampered or foreign envelope
// fails closed. A plaintext file is still read, and the next write encrypts it. Without the key nothing changes.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { AuthOperationOptions } from "@nycode/ai";
import type { AuthStorageBackend, LockResult } from "../auth/auth-storage.ts";

/** The stored form of the encrypted store. */
export interface EncryptedAuthStore {
	readonly kind: "aes-256-gcm";
	readonly ivBase64: string;
	readonly tagBase64: string;
	readonly ciphertextBase64: string;
}

const KEY_ENV = "NYCODE_MCP_AUTH_KEY";
const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

/** The encryption key from NYCODE_MCP_AUTH_KEY, undefined when unset; a key of the wrong size throws. */
export function mcpAuthKey(env: NodeJS.ProcessEnv = process.env): Buffer | undefined {
	const raw = env[KEY_ENV]?.trim();
	if (!raw) return undefined;
	const key = Buffer.from(raw, "base64");
	if (key.length !== 32) throw new Error(`${KEY_ENV} must be 32 bytes in base64 (got ${key.length} bytes)`);
	return key;
}

/** `inner` behind AES-256-GCM: callers see plaintext JSON, the file holds the envelope. */
export class EncryptedAuthStorageBackend implements AuthStorageBackend {
	private readonly inner: AuthStorageBackend;
	private readonly key: Buffer;
	private readonly aad: Buffer;

	/** `context` (the file path) is bound to the ciphertext, so an envelope copied to another store does not open. */
	constructor(inner: AuthStorageBackend, key: Buffer, context: string) {
		this.inner = inner;
		this.key = key;
		this.aad = Buffer.from(context, "utf8");
	}

	withLock<T>(fn: (current: string | undefined) => LockResult<T>): T {
		return this.inner.withLock((current) => this.sealResult(fn(this.open(current))));
	}

	withLockAsync<T>(
		fn: (current: string | undefined) => Promise<LockResult<T>>,
		options?: AuthOperationOptions,
	): Promise<T> {
		return this.inner.withLockAsync(async (current) => this.sealResult(await fn(this.open(current))), options);
	}

	private sealResult<T>(result: LockResult<T>): LockResult<T> {
		return result.next === undefined ? result : { ...result, next: sealAuthStore(result.next, this.key, this.aad) };
	}

	private open(current: string | undefined): string | undefined {
		return current === undefined ? undefined : openAuthStore(current, this.key, this.aad);
	}
}

/** The envelope for `plaintext`. */
export function sealAuthStore(plaintext: string, key: Buffer, aad: Buffer): string {
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: GCM_TAG_BYTES });
	cipher.setAAD(aad);
	const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	const envelope: EncryptedAuthStore = {
		kind: "aes-256-gcm",
		ivBase64: iv.toString("base64"),
		tagBase64: cipher.getAuthTag().toString("base64"),
		ciphertextBase64: ciphertext.toString("base64"),
	};
	return `${JSON.stringify(envelope)}\n`;
}

/** The plaintext of a stored file: an envelope is decrypted (throws when tampered), anything else is passed as-is. */
export function openAuthStore(stored: string, key: Buffer, aad: Buffer): string {
	const envelope = parseEnvelope(stored);
	if (envelope === undefined) return stored;
	try {
		const iv = Buffer.from(envelope.ivBase64, "base64");
		const tag = Buffer.from(envelope.tagBase64, "base64");
		// Only the canonical 12-byte IV and full 16-byte GCM tag are accepted.
		if (iv.length !== IV_BYTES || tag.length !== GCM_TAG_BYTES) throw new Error("bad envelope parameters");
		const decipher = createDecipheriv("aes-256-gcm", key, iv, {
			authTagLength: GCM_TAG_BYTES,
		});
		decipher.setAAD(aad);
		decipher.setAuthTag(tag);
		return Buffer.concat([
			decipher.update(Buffer.from(envelope.ciphertextBase64, "base64")),
			decipher.final(),
		]).toString("utf8");
	} catch {
		throw new Error(
			"mcp-auth.json could not be decrypted (wrong NYCODE_MCP_AUTH_KEY or the file was altered); sign in again with /mcp",
		);
	}
}

/** The envelope in `stored`, or undefined for a plaintext store (a trust boundary: the file is disk). */
function parseEnvelope(stored: string): EncryptedAuthStore | undefined {
	if (!stored.includes('"aes-256-gcm"')) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(stored);
	} catch {
		return undefined;
	}
	if (typeof raw !== "object" || raw === null || (raw as { kind?: unknown }).kind !== "aes-256-gcm") return undefined;
	const { ivBase64, tagBase64, ciphertextBase64 } = raw as Record<string, unknown>;
	if (typeof ivBase64 !== "string" || typeof tagBase64 !== "string" || typeof ciphertextBase64 !== "string")
		throw new Error("mcp-auth.json holds a malformed encrypted envelope; sign in again with /mcp");
	return { kind: "aes-256-gcm", ivBase64, tagBase64, ciphertextBase64 };
}
