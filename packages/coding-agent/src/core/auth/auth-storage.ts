/**
 * CredentialStore implementation backed by auth.json.
 * Provider auth orchestration belongs to ModelRuntime and nycode-ai Models.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@nycode/ai";
import lockfile from "proper-lockfile";
import { raceWithAbortSignal } from "../../async/abort.ts";
import { getAgentDir } from "../../config.ts";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";
import { getFileRevision, normalizePath } from "../../fs/paths.ts";
import { isOfflineModeEnabled } from "../../management-http/offline-mode.ts";
import { stripBom } from "../../text/bom.ts";
import { credentialPinHash } from "./credential-pin.ts";
import { clearConfigValueCacheEntry, isCommandConfigValue, resolveConfigValue } from "./resolve-config-value.ts";

export interface CredentialPoolAccountMeta {
	label?: string;
}

export type PooledCredential = Credential & CredentialPoolAccountMeta;

export interface CredentialPoolEntry {
	type: "pool";
	accounts: PooledCredential[];
}

export type StoredAuthEntry = Credential | CredentialPoolEntry;
type AuthStorageData = Record<string, StoredAuthEntry>;

/**
 * Parse auth.json text into its top-level object. The error never quotes the text: V8's SyntaxError message
 * includes a slice of the input, which can hold characters of a credential.
 */
function emptyAuthStorageData(): AuthStorageData {
	return Object.create(null) as AuthStorageData;
}

function parseAuthObject(content: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(content));
	} catch {
		throw new Error("Failed to read auth.json: not valid JSON");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("Invalid auth.json: expected an object");
	}
	return parsed as Record<string, unknown>;
}

function isValidSingleCredential(credential: unknown): credential is Credential {
	if (typeof credential !== "object" || credential === null || Array.isArray(credential)) return false;
	const value = credential as Record<string, unknown>;
	if (value.type === "api_key") {
		const validKey = value.key === undefined || typeof value.key === "string";
		const validEnv =
			value.env === undefined ||
			(typeof value.env === "object" &&
				value.env !== null &&
				!Array.isArray(value.env) &&
				Object.values(value.env).every((entry) => typeof entry === "string"));
		return validKey && validEnv;
	}
	if (value.type === "oauth") {
		return (
			typeof value.access === "string" &&
			typeof value.refresh === "string" &&
			typeof value.expires === "number" &&
			Number.isFinite(value.expires)
		);
	}
	return false;
}

function isValidPoolAccount(credential: unknown): credential is PooledCredential {
	if (!isValidSingleCredential(credential)) return false;
	const label = (credential as { label?: unknown }).label;
	return label === undefined || typeof label === "string";
}

function isValidCredentialPoolEntry(entry: unknown): entry is CredentialPoolEntry {
	if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
	const candidate = entry as { type?: unknown; accounts?: unknown };
	return (
		candidate.type === "pool" &&
		Array.isArray(candidate.accounts) &&
		candidate.accounts.length > 0 &&
		candidate.accounts.every(isValidPoolAccount)
	);
}

function asStoredAuthEntry(entry: unknown): StoredAuthEntry | undefined {
	if (isValidSingleCredential(entry)) return entry;
	if (isValidCredentialPoolEntry(entry)) return entry;
	return undefined;
}

function isCredentialPoolEntry(entry: StoredAuthEntry | undefined): entry is CredentialPoolEntry {
	return entry !== undefined && entry.type === "pool";
}

function resolveStoredCredential(credential: Credential, options: { allowCommands: boolean }): Credential {
	const cloned = structuredClone(credential);
	if (cloned.type !== "api_key" || !cloned.key) return cloned;
	if (!options.allowCommands && isCommandConfigValue(cloned.key)) return cloned;
	const resolvedKey = resolveConfigValue(cloned.key, cloned.env);
	if (resolvedKey === undefined) {
		delete cloned.key;
		return cloned;
	}
	cloned.key = resolvedKey;
	return cloned;
}

// On Windows, a just-removed lock directory can stay "delete pending" while another process
// (antivirus, indexer, another Nycode checking the lock) still has it open. mkdir then fails with
// EPERM until that handle closes. Retry this briefly so real permission errors still fail fast.
const MAX_EPERM_RETRIES = 5;

function getRetryableLockErrorCode(error: unknown): "ELOCKED" | "EPERM" | undefined {
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	if (code === "ELOCKED") return code;
	if (code === "EPERM" && process.platform === "win32") return code;
	return undefined;
}

export type LockResult<T> = {
	result: T;
	next?: string;
};

// The mode applies only on creation so administrator-managed modes and ACLs remain intact.
const AUTH_FILE_MODE = 0o600;

type AuthFileReload = {
	controller: AbortController;
	promise: Promise<AuthStorageData>;
	readers: number;
};

type AuthFileReadState = {
	data: AuthStorageData;
	// Read only by `=== undefined` and equality, so undefined means no revision.
	revision?: string | undefined;
	reload?: AuthFileReload | undefined;
};

let sharedAuthFileReadState: { authPath: string; readState: AuthFileReadState } | undefined;

export interface AuthStorageBackend {
	withLock<T>(fn: (current: string | undefined) => LockResult<T>): T;
	withLockAsync<T>(
		fn: (current: string | undefined) => Promise<LockResult<T>>,
		options?: AuthOperationOptions,
	): Promise<T>;
}

export class FileAuthStorageBackend implements AuthStorageBackend {
	private authPath: string;

	constructor(authPath: string = join(getAgentDir(), "auth.json")) {
		this.authPath = normalizePath(authPath);
	}

	private ensureParentDir(): void {
		const dir = dirname(this.authPath);
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
		}
	}

	private ensureFileExists(): void {
		if (existsSync(this.authPath)) return;
		try {
			// Exclusive create: another process may write credentials between the check above and this write, and an
			// unconditional write of "{}" would erase them.
			writeFileSync(this.authPath, "{}", { flag: "wx", mode: AUTH_FILE_MODE });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}

	private acquireLockSyncWithRetry(path: string): () => void {
		const maxAttempts = 10;
		const delayMs = 20;
		for (let attempt = 1; ; attempt++) {
			try {
				// Lock the resolved file so symlinked aliases of auth.json share one lock (#11655).
				return lockfile.lockSync(path);
			} catch (error) {
				if (!getRetryableLockErrorCode(error) || attempt === maxAttempts) throw error;
				const start = Date.now();
				while (Date.now() - start < delayMs) {
					// Sleep synchronously to avoid changing callers to async.
				}
			}
		}
	}

	withLock<T>(fn: (current: string | undefined) => LockResult<T>): T {
		this.ensureParentDir();
		this.ensureFileExists();

		let release: (() => void) | undefined;
		try {
			release = this.acquireLockSyncWithRetry(this.authPath);
			const current = existsSync(this.authPath) ? readFileSync(this.authPath, "utf-8") : undefined;
			const { result, next } = fn(current);
			if (next !== undefined) {
				writeFileAtomicSync(this.authPath, next, AUTH_FILE_MODE);
			}
			return result;
		} finally {
			if (release) {
				release();
			}
		}
	}

	private async acquireLockAsync(
		signal: AbortSignal | undefined,
		onCompromised: (error: Error) => void,
	): Promise<() => Promise<void>> {
		const staleMs = 30_000;
		const maxDelayMs = 2_000;
		const deadline = Date.now() + staleMs;
		let retry = 0;
		let epermRetries = 0;
		while (true) {
			signal?.throwIfAborted();
			let release: (() => Promise<void>) | undefined;
			try {
				// Lock the resolved file so symlinked aliases of auth.json share one lock (#11655).
				release = await lockfile.lock(this.authPath, {
					retries: 0,
					stale: staleMs,
					onCompromised,
				});
			} catch (error) {
				signal?.throwIfAborted();
				const code = getRetryableLockErrorCode(error);
				const remainingMs = deadline - Date.now();
				if (!code || remainingMs <= 0) throw error;
				// The 30s deadline is for waiting on another holder; cap EPERM retries separately.
				if (code === "EPERM" && ++epermRetries > MAX_EPERM_RETRIES) throw error;
				const baseDelayMs = Math.min(10 * 2 ** retry, maxDelayMs / 2);
				retry++;
				const delayMs = Math.min(Math.round(baseDelayMs * (1 + Math.random())), remainingMs);
				if (signal) await sleep(delayMs, undefined, { signal });
				else await sleep(delayMs);
				continue;
			}
			if (signal?.aborted) {
				await release();
				signal.throwIfAborted();
			}
			return release;
		}
	}

	async withLockAsync<T>(
		fn: (current: string | undefined) => Promise<LockResult<T>>,
		options?: AuthOperationOptions,
	): Promise<T> {
		options?.signal?.throwIfAborted();
		this.ensureParentDir();
		this.ensureFileExists();

		let release: (() => Promise<void>) | undefined;
		let lockCompromised = false;
		let lockCompromisedError: Error | undefined;
		const throwIfCompromised = () => {
			if (lockCompromised) {
				throw lockCompromisedError ?? new Error("Auth storage lock was compromised");
			}
		};

		try {
			release = await this.acquireLockAsync(options?.signal, (error) => {
				lockCompromised = true;
				lockCompromisedError = error;
			});

			throwIfCompromised();
			options?.signal?.throwIfAborted();
			const current = existsSync(this.authPath) ? readFileSync(this.authPath, "utf-8") : undefined;
			const { result, next } = await fn(current);
			throwIfCompromised();
			options?.signal?.throwIfAborted();
			if (next !== undefined) {
				writeFileAtomicSync(this.authPath, next, AUTH_FILE_MODE);
			}
			throwIfCompromised();
			return result;
		} finally {
			if (release) {
				try {
					await release();
				} catch {
					// Ignore unlock errors when lock is compromised.
				}
			}
		}
	}
}

export class ReadOnlyAuthStorage implements CredentialStore {
	private readonly authPath: string;
	private data: AuthStorageData | undefined;

	constructor(authPath: string = join(getAgentDir(), "auth.json")) {
		this.authPath = normalizePath(authPath);
	}

	private load(): AuthStorageData {
		if (this.data) return this.data;

		let content: string;
		try {
			content = readFileSync(this.authPath, "utf-8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				this.data = emptyAuthStorageData();
				return this.data;
			}
			throw new Error(`Failed to read auth.json: ${error instanceof Error ? error.message : String(error)}`);
		}

		const parsed = parseAuthObject(content);
		const validated = emptyAuthStorageData();
		for (const [providerId, rawEntry] of Object.entries(parsed)) {
			const entry = asStoredAuthEntry(rawEntry);
			if (!entry) {
				throw new Error(`Invalid auth.json credential for provider "${providerId}"`);
			}
			validated[providerId] = entry;
		}

		this.data = validated;
		return this.data;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const entry = this.load()[providerId];
		const credential = isCredentialPoolEntry(entry) ? entry.accounts[0] : entry;
		options?.signal?.throwIfAborted();
		if (!credential) return undefined;
		return resolveStoredCredential(credential, { allowCommands: false });
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		const credentials = Object.entries(this.load())
			.map(([providerId, entry]) => {
				const primary = isCredentialPoolEntry(entry) ? entry.accounts[0] : entry;
				return primary ? { providerId, type: primary.type } : undefined;
			})
			.filter((item): item is CredentialInfo => item !== undefined);
		options?.signal?.throwIfAborted();
		return credentials;
	}

	async modify(
		_providerId: string,
		_fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		_options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		throw new Error("Read-only credential storage cannot modify auth.json");
	}

	async delete(_providerId: string, _options?: AuthOperationOptions): Promise<void> {
		throw new Error("Read-only credential storage cannot modify auth.json");
	}
}

export class InMemoryAuthStorageBackend implements AuthStorageBackend {
	private value: string | undefined;
	private asyncChain: Promise<unknown> = Promise.resolve();

	withLock<T>(fn: (current: string | undefined) => LockResult<T>): T {
		const { result, next } = fn(this.value);
		if (next !== undefined) {
			this.value = next;
		}
		return result;
	}

	withLockAsync<T>(
		fn: (current: string | undefined) => Promise<LockResult<T>>,
		options?: AuthOperationOptions,
	): Promise<T> {
		const previous = this.asyncChain;
		const operation = (async () => {
			await previous.catch(() => {});
			options?.signal?.throwIfAborted();
			const { result, next } = await fn(this.value);
			options?.signal?.throwIfAborted();
			if (next !== undefined) {
				this.value = next;
			}
			return result;
		})();
		this.asyncChain = operation.catch(() => {});
		return raceWithAbortSignal(operation, options?.signal);
	}
}

/**
 * Credential storage backed by a JSON file.
 */
export class AuthStorage implements CredentialStore {
	private storage: AuthStorageBackend;
	private authPath: string | undefined;
	private readState: AuthFileReadState;
	private activeSessionId: string | undefined;
	private readonly defaultPins = new Map<string, string>();
	private readonly sessionPins = new Map<string, Map<string, string>>();
	private readonly accountCooldowns = new Map<string, number>();

	private constructor(storage: AuthStorageBackend, authPath?: string) {
		this.storage = storage;
		this.authPath = authPath;
		this.readState =
			authPath && sharedAuthFileReadState?.authPath === authPath
				? sharedAuthFileReadState.readState
				: { data: emptyAuthStorageData() };
		if (authPath && !sharedAuthFileReadState) {
			sharedAuthFileReadState = { authPath, readState: this.readState };
		}
		if (authPath) {
			const revision = getFileRevision(authPath);
			if (revision !== undefined && revision === this.readState.revision) return;
		}
		this.reload();
	}

	static create(authPath: string = join(getAgentDir(), "auth.json")): AuthStorage {
		const normalizedAuthPath = normalizePath(authPath);
		return new AuthStorage(new FileAuthStorageBackend(normalizedAuthPath), normalizedAuthPath);
	}

	static fromStorage(storage: AuthStorageBackend): AuthStorage {
		return new AuthStorage(storage);
	}

	static inMemory(data: AuthStorageData = {}): AuthStorage {
		const storage = new InMemoryAuthStorageBackend();
		storage.withLock(() => ({ result: undefined, next: JSON.stringify(data, null, 2) }));
		return AuthStorage.fromStorage(storage);
	}

	private extractValidEntries(raw: Record<string, unknown>): AuthStorageData {
		const data = emptyAuthStorageData();
		for (const [providerId, entry] of Object.entries(raw)) {
			const valid = asStoredAuthEntry(entry);
			if (valid) data[providerId] = valid;
		}
		return data;
	}

	private parseStorageData(content: string | undefined): AuthStorageData {
		if (!content) {
			return emptyAuthStorageData();
		}
		return this.extractValidEntries(parseAuthObject(content));
	}

	private updateReadState(data: AuthStorageData, revision?: string): void {
		this.readState.data = data;
		this.readState.revision = revision;
	}

	/**
	 * Reload credentials from storage.
	 */
	reload(): void {
		let content: string | undefined;
		let revision: string | undefined;
		try {
			this.storage.withLock((current) => {
				content = current;
				revision = this.authPath ? getFileRevision(this.authPath) : undefined;
				return { result: undefined };
			});
			this.updateReadState(this.parseStorageData(content), revision);
		} catch {
			// Preserve the last valid in-memory snapshot.
		}
	}

	private async reloadFromStorageAsync(options?: AuthOperationOptions): Promise<AuthStorageData> {
		return this.storage.withLockAsync(async (content) => {
			const currentData = this.parseStorageData(content);
			const revision = this.authPath ? getFileRevision(this.authPath) : undefined;
			this.updateReadState(currentData, revision);
			return { result: currentData };
		}, options);
	}

	private async readLatestData(options?: AuthOperationOptions): Promise<AuthStorageData> {
		options?.signal?.throwIfAborted();
		if (!this.authPath) {
			const reload = this.reloadFromStorageAsync(options);
			return options?.signal ? reload : reload.catch(() => this.readState.data);
		}
		const revision = getFileRevision(this.authPath);
		if (revision !== undefined && revision === this.readState.revision) return this.readState.data;
		if (!this.readState.reload) {
			const controller = new AbortController();
			const reload: AuthFileReload = {
				controller,
				promise: this.reloadFromStorageAsync({ signal: controller.signal }),
				readers: 0,
			};
			this.readState.reload = reload;
			void reload.promise.then(
				() => {
					if (this.readState.reload === reload) this.readState.reload = undefined;
				},
				() => {
					if (this.readState.reload === reload) this.readState.reload = undefined;
				},
			);
		}

		const reload = this.readState.reload;
		reload.readers++;
		try {
			const result = raceWithAbortSignal(reload.promise, options?.signal);
			return options?.signal ? await result : await result.catch(() => this.readState.data);
		} finally {
			reload.readers--;
			if (reload.readers === 0 && this.readState.reload === reload) {
				this.readState.reload = undefined;
				reload.controller.abort();
			}
		}
	}

	/** Bind active session id and optional restored provider pin hashes for cache-preserving multi-account selection. */
	setSessionAffinity(sessionId: string | undefined, restoredPins?: ReadonlyMap<string, string>): void {
		this.activeSessionId = sessionId;
		if (sessionId && restoredPins) {
			this.sessionPins.set(sessionId, new Map(restoredPins));
		}
	}

	getSessionPinHash(providerId: string, sessionId = this.activeSessionId): string | undefined {
		if (!sessionId) return undefined;
		return this.sessionPins.get(sessionId)?.get(providerId);
	}

	private getActivePinHash(providerId: string): string | undefined {
		if (this.activeSessionId) return this.sessionPins.get(this.activeSessionId)?.get(providerId);
		return this.defaultPins.get(providerId);
	}

	private setActivePinHash(providerId: string, hash: string): void {
		if (!this.activeSessionId) {
			this.defaultPins.set(providerId, hash);
			return;
		}
		let map = this.sessionPins.get(this.activeSessionId);
		if (!map) {
			map = new Map();
			this.sessionPins.set(this.activeSessionId, map);
		}
		map.set(providerId, hash);
	}

	/** The account a request uses: the session's pinned account while healthy, else the first healthy one. */
	private selectPoolAccount(
		providerId: string,
		accounts: readonly PooledCredential[],
		now = Date.now(),
	): { index: number; account: PooledCredential } | undefined {
		const [first] = accounts;
		if (first === undefined) return undefined;
		if (accounts.length === 1) return { index: 0, account: first };
		const isHealthy = (account: PooledCredential) =>
			(this.accountCooldowns.get(`${providerId}:${credentialPinHash(providerId, account)}`) ?? 0) <= now;
		const pinnedHash = this.getActivePinHash(providerId);
		if (pinnedHash) {
			for (const [index, account] of accounts.entries()) {
				if (credentialPinHash(providerId, account) !== pinnedHash) continue;
				if (isHealthy(account)) return { index, account };
				break;
			}
		}
		let chosen = { index: 0, account: first };
		for (const [index, account] of accounts.entries()) {
			if (!isHealthy(account)) continue;
			chosen = { index, account };
			break;
		}
		this.setActivePinHash(providerId, credentialPinHash(providerId, chosen.account));
		return chosen;
	}

	/**
	 * Place the currently selected account in a multi-credential pool on cooldown and rotate
	 * to the next healthy sibling account. Disabled in benchmark/offline modes (`NYCODE_BENCH=1`,
	 * offline mode) so shared OAuth tokens are never cross-rotated across benchmark containers.
	 */
	async rotateOnQuotaError(
		providerId: string,
		options: {
			// Read only via `??` / truthiness; `undefined` means absent.
			cooldownMs?: number | undefined;
			now?: number | undefined;
			env?: NodeJS.ProcessEnv | undefined;
			signal?: AbortSignal | undefined;
		} = {},
	): Promise<boolean> {
		const env = options.env ?? process.env;
		if (env.NYCODE_BENCH === "1" || isOfflineModeEnabled(env)) return false;
		const entry = (await this.readLatestData(options.signal ? { signal: options.signal } : undefined))[providerId];
		if (!isCredentialPoolEntry(entry) || entry.accounts.length <= 1) return false;
		const now = options.now ?? Date.now();
		const cooldownMs = options.cooldownMs ?? 60_000;
		const current = this.selectPoolAccount(providerId, entry.accounts, now);
		if (!current) return false;
		const currentIdx = current.index;
		const currentHash = credentialPinHash(providerId, current.account);
		this.accountCooldowns.set(`${providerId}:${currentHash}`, now + cooldownMs);

		for (let offset = 1; offset < entry.accounts.length; offset++) {
			const nextAcc = entry.accounts[(currentIdx + offset) % entry.accounts.length];
			if (!nextAcc) continue;
			const nextHash = credentialPinHash(providerId, nextAcc);
			if ((this.accountCooldowns.get(`${providerId}:${nextHash}`) ?? 0) <= now) {
				this.setActivePinHash(providerId, nextHash);
				return true;
			}
		}
		return false;
	}

	/** Configure a multi-account credential pool for `providerId` in `auth.json`. */
	async setCredentialPool(
		providerId: string,
		accounts: readonly PooledCredential[],
		options?: AuthOperationOptions,
	): Promise<void> {
		const [only] = accounts;
		if (only === undefined) {
			await this.delete(providerId, options);
			return;
		}
		let latestData = this.readState.data;
		await this.storage.withLockAsync(async (content) => {
			const currentRaw = content ? parseAuthObject(content) : {};
			const nextEntry: StoredAuthEntry =
				accounts.length === 1 ? structuredClone(only) : { type: "pool", accounts: structuredClone([...accounts]) };
			const mergedRaw: Record<string, unknown> = { ...currentRaw, [providerId]: nextEntry };
			latestData = this.extractValidEntries(mergedRaw);
			return { result: undefined, next: JSON.stringify(mergedRaw, null, 2) };
		}, options);
		this.updateReadState(latestData);
	}

	async read(provider: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		const entry = (await this.readLatestData(options))[provider];
		options?.signal?.throwIfAborted();
		if (!entry) return undefined;
		const credential = isCredentialPoolEntry(entry)
			? this.selectPoolAccount(provider, entry.accounts)?.account
			: entry;
		if (!credential) return undefined;
		return resolveStoredCredential(credential, { allowCommands: true });
	}

	async modify(
		provider: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		let latestData = this.readState.data;
		let revision: string | undefined;
		let written: Credential | undefined;
		const result = await this.storage.withLockAsync(async (content) => {
			const currentRaw = content ? parseAuthObject(content) : {};
			const currentData = this.extractValidEntries(currentRaw);
			const currentEntry = currentData[provider];
			if (isCredentialPoolEntry(currentEntry)) {
				const selected = this.selectPoolAccount(provider, currentEntry.accounts);
				const idx = selected?.index ?? 0;
				const currentAccount = selected?.account;
				const next = await fn(currentAccount ? structuredClone(currentAccount) : undefined);
				if (next === undefined) {
					latestData = currentData;
					revision = this.authPath ? getFileRevision(this.authPath) : undefined;
					return { result: currentAccount ? structuredClone(currentAccount) : undefined };
				}
				const nextAccounts = [...currentEntry.accounts];
				nextAccounts[idx] = { ...(currentAccount?.label ? { label: currentAccount.label } : {}), ...next };
				const mergedRaw: Record<string, unknown> = {
					...currentRaw,
					[provider]: { type: "pool", accounts: nextAccounts },
				};
				latestData = this.extractValidEntries(mergedRaw);
				written = next;
				this.setActivePinHash(provider, credentialPinHash(provider, next));
				return { result: structuredClone(next), next: JSON.stringify(mergedRaw, null, 2) };
			}

			const next = await fn(currentEntry ? structuredClone(currentEntry) : undefined);
			if (next === undefined) {
				latestData = currentData;
				revision = this.authPath ? getFileRevision(this.authPath) : undefined;
				return { result: currentEntry ? structuredClone(currentEntry) : undefined };
			}

			const mergedRaw: Record<string, unknown> = { ...currentRaw, [provider]: next };
			latestData = this.extractValidEntries(mergedRaw);
			written = next;
			return { result: structuredClone(next), next: JSON.stringify(mergedRaw, null, 2) };
		}, options);
		this.updateReadState(latestData, revision);
		// Command results are cached for the process. Saving a `!command` key, even the same one, runs it
		// again, so signing in to a secrets manager and saving the key again recovers from a failure.
		if (written?.type === "api_key" && written.key) clearConfigValueCacheEntry(written.key);
		return result;
	}

	async delete(provider: string, options?: AuthOperationOptions): Promise<void> {
		let latestData = this.readState.data;
		await this.storage.withLockAsync(async (content) => {
			const currentRaw = content ? parseAuthObject(content) : {};
			delete currentRaw[provider];
			latestData = this.extractValidEntries(currentRaw);
			return { result: undefined, next: JSON.stringify(currentRaw, null, 2) };
		}, options);
		this.updateReadState(latestData);
	}

	/** List credential metadata without resolving configured key values. */
	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		const entries = Object.entries(await this.readLatestData(options));
		options?.signal?.throwIfAborted();
		return entries
			.map(([providerId, entry]) => {
				const primary = isCredentialPoolEntry(entry) ? entry.accounts[0] : entry;
				return primary ? { providerId, type: primary.type } : undefined;
			})
			.filter((item): item is CredentialInfo => item !== undefined);
	}
}

/**
 * One-off synchronous read of a stored credential from an auth.json file,
 * without instantiating a store or resolving configured key values.
 */
export function readStoredCredential(
	providerId: string,
	authPath: string = join(getAgentDir(), "auth.json"),
): Credential | undefined {
	try {
		const raw = parseAuthObject(readFileSync(normalizePath(authPath), "utf-8"));
		const entry = asStoredAuthEntry(raw[providerId]);
		if (!entry) return undefined;
		const credential = isCredentialPoolEntry(entry) ? entry.accounts[0] : entry;
		return credential ? structuredClone(credential) : undefined;
	} catch {
		return undefined;
	}
}
