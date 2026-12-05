import type { Api, AuthCheck, AuthOperationOptions, AuthType, Model, MutableModels } from "@nycode/ai";
import { operationSignal } from "../../../async/abort.ts";
import type { RuntimeCredentials } from "../../auth/runtime-credentials.ts";
import type { AuthStatus } from "../../providers/provider-composer.ts";

/** What the runtime last learned about its catalog and which providers have usable credentials. */
export interface ModelRuntimeSnapshot {
	all: readonly Model<Api>[];
	available: readonly Model<Api>[];
	configuredProviders: ReadonlySet<string>;
	storedProviders: ReadonlySet<string>;
	auth: ReadonlyMap<string, AuthCheck | undefined>;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Keeps the synchronous snapshot of model availability in step with the asynchronous credential checks.
 * Sequence numbers make a pass that started before a newer change drop its result instead of overwriting it.
 */
export class AvailabilityTracker {
	readonly #models: MutableModels;
	readonly #credentials: RuntimeCredentials;
	#snapshot: ModelRuntimeSnapshot = {
		all: [],
		available: [],
		configuredProviders: new Set(),
		storedProviders: new Set(),
		auth: new Map(),
	};
	#refreshSeq = 0;
	#errorSeq = 0;
	readonly #providerSeq = new Map<string, number>();
	#error: string | undefined;

	constructor(models: MutableModels, credentials: RuntimeCredentials) {
		this.#models = models;
		this.#credentials = credentials;
	}

	get snapshot(): ModelRuntimeSnapshot {
		return this.#snapshot;
	}

	/** Message of the latest failed availability check, cleared by the next one that succeeds. */
	get error(): string | undefined {
		return this.#error;
	}

	/** Re-read the model list after the catalog changed. Availability stays as it was until the next check. */
	syncCatalog(): void {
		const all = [...this.#models.getModels()];
		this.#snapshot = {
			...this.#snapshot,
			all,
			available: all.filter((model) => this.#snapshot.configuredProviders.has(model.provider)),
		};
	}

	/** Check every provider. A newer pass, or a change to one provider, makes this pass drop its result. */
	refreshAll(signal?: AbortSignal): Promise<void> {
		const seq = ++this.#refreshSeq;
		for (const [providerId, providerSeq] of this.#providerSeq) {
			this.#providerSeq.set(providerId, providerSeq + 1);
		}
		const errorSeq = ++this.#errorSeq;
		const effectiveSignal = operationSignal(signal);
		return this.#runAll(seq, errorSeq, effectiveSignal).catch((error) => {
			if (errorSeq === this.#errorSeq && !effectiveSignal.aborted) this.#error = errorMessage(error);
			throw error;
		});
	}

	async #runAll(seq: number, errorSeq: number, signal: AbortSignal): Promise<void> {
		const providers = this.#models.getProviders();
		const [available, checks, credentials] = await Promise.all([
			this.#models.getAvailable(undefined, { signal }),
			Promise.all(
				providers.map(
					async (provider): Promise<[string, AuthCheck | undefined]> => [
						provider.id,
						await this.#models.checkAuth(provider.id, { signal }),
					],
				),
			),
			this.#credentials.list({ signal }),
		]);
		if (seq !== this.#refreshSeq) return;
		const auth = new Map(checks);
		const configuredProviders = new Set(
			checks
				.filter((entry): entry is [string, AuthCheck] => entry[1] !== undefined)
				.map(([providerId]) => providerId),
		);
		this.#snapshot = {
			all: [...this.#models.getModels()],
			available: [...available],
			configuredProviders,
			storedProviders: new Set(credentials.map((entry) => entry.providerId)),
			auth,
		};
		if (errorSeq === this.#errorSeq) this.#error = undefined;
	}

	/** Check one provider and fold the result into the snapshot. Throws when the check fails or `signal` aborts. */
	async refreshProvider(providerId: string, signal: AbortSignal): Promise<void> {
		// Invalidate any full availability pass that started before this credential change.
		++this.#refreshSeq;
		const providerSeq = (this.#providerSeq.get(providerId) ?? 0) + 1;
		this.#providerSeq.set(providerId, providerSeq);
		const errorSeq = ++this.#errorSeq;
		try {
			const [available, auth, credential] = await Promise.all([
				this.#models.getAvailable(providerId, { signal }),
				this.#models.checkAuth(providerId, { signal }),
				this.#credentials.read(providerId, { signal }),
			]);
			signal.throwIfAborted();
			if (this.#providerSeq.get(providerId) !== providerSeq) return;
			const configuredProviders = new Set(this.#snapshot.configuredProviders);
			const storedProviders = new Set(this.#snapshot.storedProviders);
			const authByProvider = new Map(this.#snapshot.auth);
			if (auth) {
				configuredProviders.add(providerId);
				authByProvider.set(providerId, auth);
			} else {
				configuredProviders.delete(providerId);
				authByProvider.delete(providerId);
			}
			if (credential) storedProviders.add(providerId);
			else storedProviders.delete(providerId);
			const all = [...this.#models.getModels()];
			const availableById = new Map(
				[...this.#snapshot.available.filter((model) => model.provider !== providerId), ...available].map(
					(model) => [`${model.provider}\0${model.id}`, model],
				),
			);
			this.#snapshot = {
				all,
				available: all.flatMap((model) => availableById.get(`${model.provider}\0${model.id}`) ?? []),
				configuredProviders,
				storedProviders,
				auth: authByProvider,
			};
			if (errorSeq === this.#errorSeq) this.#error = undefined;
		} catch (error) {
			if (this.#providerSeq.get(providerId) === providerSeq && errorSeq === this.#errorSeq && !signal.aborted) {
				this.#error = errorMessage(error);
			}
			throw error;
		}
	}

	/** The available models of one provider, recording a failed check as the availability error. */
	async getAvailable(providerId: string, options?: AuthOperationOptions): Promise<readonly Model<Api>[]> {
		const errorSeq = ++this.#errorSeq;
		try {
			const available = await this.#models.getAvailable(providerId, options);
			if (errorSeq === this.#errorSeq) this.#error = undefined;
			return available;
		} catch (error) {
			if (errorSeq === this.#errorSeq && !options?.signal?.aborted) this.#error = errorMessage(error);
			throw error;
		}
	}

	/**
	 * Mark a newly registered provider as configured when it has a stored credential or a configured
	 * API key. Availability checks run asynchronously, and callers such as initial model selection
	 * read the snapshot before they finish. The next availability pass replaces this entry.
	 */
	markProvisionallyConfigured(providerId: string, configuredStatus: AuthStatus | undefined, type: AuthType): void {
		if (!this.#snapshot.storedProviders.has(providerId) && !configuredStatus?.configured) return;
		const configuredProviders = new Set(this.#snapshot.configuredProviders).add(providerId);
		const auth = new Map(this.#snapshot.auth);
		// Never clobber a real check result.
		if (!auth.get(providerId)) auth.set(providerId, { type, source: "configured provider" });
		this.#snapshot = {
			...this.#snapshot,
			auth,
			configuredProviders,
			available: this.#snapshot.all.filter((model) => configuredProviders.has(model.provider)),
		};
	}

	/**
	 * A provider of only virtual models needs no credentials. Mark it configured now: session restore checks
	 * auth before the refresh that follows registration lands.
	 */
	markVirtualProviderConfigured(providerId: string): void {
		if (this.#snapshot.configuredProviders.has(providerId)) return;
		const auth = new Map(this.#snapshot.auth).set(providerId, { type: "api_key", source: "virtual" });
		const configuredProviders = new Set(this.#snapshot.configuredProviders).add(providerId);
		this.#snapshot = { ...this.#snapshot, auth, configuredProviders };
	}
}
