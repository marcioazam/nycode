import { HeadlessOAuthRelay, shouldUseHeadlessOAuth } from "../acp/policy/headless-oauth.ts";
import { type AntigravityQuotaSnapshot, parseUsageQuota } from "../acp/policy/usage-quota.ts";
import {
	type AntigravityAuthHealth,
	clearAntigravityCredentials,
	inspectAntigravityAuth,
	removeConversation,
} from "../acp/process/antigravity.ts";
import { providerAcpDirectory } from "../acp/process/credential-storage.ts";
import type { AntigravityAcpConnection } from "../acp/protocol/connection.ts";
import { AntigravityAcpError, abortError } from "../acp/protocol/errors.ts";
import { type AcpModelInfo, sessionModels } from "../acp/protocol/session-state.ts";
import { ensureAntigravityAcpReady } from "../acp/setup/setup.ts";
import { credentialIdentity, hasSavedGoogleLogin } from "../auth.ts";
import { resolveUtilityCwd } from "../config.ts";
import { BindingPool } from "./binding-pool.ts";
import { authenticateForCredential, type ManualGoogleLoginInteraction } from "./bindings.ts";

const QUOTA_CACHE_MS = 60_000;
const QUOTA_TIMEOUT_MS = 30_000;

/** Short-lived utility sessions for the account: login, API-key check, model discovery and /usage quota. */
export abstract class AccountRuntime extends BindingPool {
	async discoverModels(apiKey: string | undefined, signal?: AbortSignal): Promise<AcpModelInfo[]> {
		this.assertActive();
		const epoch = this.bindingEpoch;
		if (signal?.aborted) throw abortError();
		if (this.ensureAgent) await ensureAntigravityAcpReady();
		if (signal?.aborted) throw abortError();
		this.assertEpoch(epoch);
		const cwd = resolveUtilityCwd();
		const connection = this.createConnection({ cwd }, apiKey);
		try {
			const initialize = await connection.initialize(signal);
			this.assertEpoch(epoch);
			await authenticateForCredential(connection, initialize, apiKey, signal);
			this.assertEpoch(epoch);
			const session = await connection.newSession(cwd, signal);
			this.assertEpoch(epoch);
			return sessionModels(session)?.availableModels ?? [];
		} finally {
			await connection.close();
		}
	}

	/** Live quota from agy's own `/usage`, which answers without model inference. */
	async quota(apiKey: string | undefined, signal?: AbortSignal): Promise<AntigravityQuotaSnapshot> {
		this.assertActive();
		if (signal?.aborted) throw abortError();
		const credentialId = credentialIdentity(apiKey);
		if (this.quotaCache?.credentialId === credentialId && Date.now() - this.quotaCache.snapshot.at < QUOTA_CACHE_MS) {
			return this.quotaCache.snapshot;
		}
		const epoch = this.bindingEpoch;
		if (this.quotaInFlight?.epoch !== epoch || this.quotaInFlight.credentialId !== credentialId) {
			const request = {
				epoch,
				credentialId,
				snapshot: this.fetchQuota(apiKey)
					.then((snapshot) => {
						if (this.bindingEpoch === epoch && this.quotaInFlight === request)
							this.quotaCache = { credentialId, snapshot };
						return snapshot;
					})
					.finally(() => {
						if (this.quotaInFlight === request) this.quotaInFlight = undefined;
					}),
			};
			this.quotaInFlight = request;
		}
		const shared = this.quotaInFlight.snapshot;
		if (!signal) return shared;
		// One caller's abort must not cancel the request other callers share.
		return new Promise((resolve, reject) => {
			const onAbort = () => reject(abortError());
			signal.addEventListener("abort", onAbort, { once: true });
			shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
		});
	}

	// A separate short-lived process, never a user's warm session, so `/usage` cannot race user turns.
	protected async fetchQuota(apiKey: string | undefined): Promise<AntigravityQuotaSnapshot> {
		this.assertActive();
		const epoch = this.bindingEpoch;
		if (this.ensureAgent) await ensureAntigravityAcpReady();
		this.assertEpoch(epoch);
		let sessionId: string | undefined;
		let text = "";
		const cwd = resolveUtilityCwd();
		const connection = this.createConnection(
			{
				cwd,
				promptIdleTimeoutMs: QUOTA_TIMEOUT_MS,
				handlers: {
					onUpdate: ({ sessionId: id, update }) => {
						if (
							id === sessionId &&
							update.sessionUpdate === "agent_message_chunk" &&
							update.content.type === "text"
						)
							text += update.content.text;
					},
					onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
				},
			},
			apiKey,
		);
		try {
			const initialize = await connection.initialize();
			this.assertEpoch(epoch);
			await authenticateForCredential(connection, initialize, apiKey);
			this.assertEpoch(epoch);
			sessionId = (await connection.newSession(cwd)).sessionId;
			this.assertEpoch(epoch);
			// agy answers a bare "/usage" text block itself: no model turn, no quota spent.
			await connection.prompt({ sessionId, prompt: [{ type: "text", text: "/usage" }] });
			return parseUsageQuota(text);
		} finally {
			await connection.close();
			// agy keeps no index and offers no delete RPC; remove the files only once the process is gone (close() can give up on a process that ignored SIGKILL).
			if (sessionId && !connection.process.alive)
				removeConversation(sessionId, providerAcpDirectory(this.geminiHome));
		}
	}

	async loginGoogle(
		signal?: AbortSignal,
		onProgress?: (message: string) => void,
		manualInteraction?: ManualGoogleLoginInteraction,
	): Promise<void> {
		this.assertActive();
		signal?.throwIfAborted();
		const epoch = this.bindingEpoch;
		const env = { ...process.env };
		delete env.GEMINI_API_KEY;
		const useManualOAuth = manualInteraction !== undefined && shouldUseHeadlessOAuth();
		const relay = useManualOAuth ? new HeadlessOAuthRelay(env) : undefined;
		let connection: AntigravityAcpConnection | undefined;
		try {
			if (this.ensureAgent) await ensureAntigravityAcpReady(onProgress);
			this.assertEpoch(epoch);
			signal?.throwIfAborted();
			// An explicit /login must not authenticate by silently reusing the old account.
			await this.logout();
			signal?.throwIfAborted();
			const loginEpoch = this.bindingEpoch;
			const cwd = resolveUtilityCwd();
			connection = this.createConnection({ cwd, env: relay?.env ?? env });
			const initialize = await connection.initialize(signal);
			this.assertEpoch(loginEpoch);
			const method = initialize.authMethods?.find((candidate) =>
				/log\s*in\s+with\s+google|google\s+account|oauth-personal/iu.test(`${candidate.id} ${candidate.name}`),
			);
			if (!method) throw new AntigravityAcpError("auth", "Antigravity ACP did not advertise Google login");
			const authentication = connection.authenticate(
				{ methodId: method.id },
				signal,
				relay ? 10 * 60_000 : undefined,
			);
			void authentication.catch(() => undefined);
			if (relay && manualInteraction) {
				const captured = await raceAuthentication(relay.waitForAuthorization(signal), authentication);
				if (!captured.authenticated) {
					const instructions =
						"Open this URL in a browser on your local machine. After Google redirects to localhost, the page may fail to load; copy the complete localhost URL from the browser address bar and paste it below.";
					manualInteraction.showAuthorizationUrl(captured.value.url, instructions);
					const promptController = new AbortController();
					let entered: Awaited<ReturnType<typeof raceAuthentication<string>>>;
					try {
						entered = await raceAuthentication(
							manualInteraction.promptForCallback(promptController.signal),
							authentication,
						);
					} catch (error) {
						promptController.abort();
						throw error;
					}
					if (entered.authenticated) {
						promptController.abort();
					} else {
						await relay.forwardCallback(entered.value, captured.value, signal);
					}
				}
			}
			await authentication;
			this.assertEpoch(loginEpoch);
			await connection.newSession(cwd, signal);
			this.assertEpoch(loginEpoch);
			if (!hasSavedGoogleLogin(this.geminiHome)) {
				throw new AntigravityAcpError("auth", "Antigravity did not save a Google login for this Pi profile");
			}
		} finally {
			relay?.dispose();
			await connection?.close();
		}
	}

	async verifyApiKey(apiKey: string, signal?: AbortSignal, onProgress?: (message: string) => void): Promise<void> {
		this.assertActive();
		if (signal?.aborted) throw abortError();
		const epoch = this.bindingEpoch;
		if (this.ensureAgent) await ensureAntigravityAcpReady(onProgress);
		if (signal?.aborted) throw abortError();
		this.assertEpoch(epoch);
		const cwd = resolveUtilityCwd();
		const connection = this.createConnection({ cwd });
		try {
			const initialize = await connection.initialize(signal);
			this.assertEpoch(epoch);
			await authenticateForCredential(connection, initialize, apiKey, signal);
			this.assertEpoch(epoch);
			await connection.newSession(cwd, signal);
			this.assertEpoch(epoch);
		} finally {
			await connection.close();
		}
	}

	inspectLocalAuth(): AntigravityAuthHealth {
		return inspectAntigravityAuth(providerAcpDirectory(this.geminiHome));
	}

	logout(): Promise<void> {
		if (!this.logoutInFlight) {
			this.logoutInFlight = this.resetAuthentication().finally(() => {
				this.logoutInFlight = undefined;
			});
		}
		return this.logoutInFlight;
	}

	protected async resetAuthentication(): Promise<void> {
		this.quotaCache = undefined;
		await this.closeBindings();
		clearAntigravityCredentials(providerAcpDirectory(this.geminiHome));
		this.sessionStore?.clear();
	}
}

async function raceAuthentication<T>(
	step: Promise<T>,
	authentication: Promise<void>,
): Promise<{ authenticated: true } | { authenticated: false; value: T }> {
	return Promise.race([
		step.then((value) => ({ authenticated: false as const, value })),
		authentication.then(() => ({ authenticated: true as const })),
	]);
}
