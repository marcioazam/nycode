/**
 * Teardown of a session: aborts what is running, invalidates the extension runner, and releases timers, handlers,
 * the sandbox runtime and the budget environment variable.
 */

import { cleanupSessionResources } from "@nycode/ai/compat";
import { getCompactUpToHandler, setCompactUpToHandler } from "../../../extensions/_shared/seams/rewind-files.ts";
import { getActiveSandboxRuntime, setActiveSandboxRuntime } from "../../sandbox/runtime.ts";

import type { SessionState } from "./session-state.ts";

export class SessionLifecycle {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Remove all listeners and disconnect from agent.
	 * Call this when completely done with the session.
	 */
	dispose(): void {
		this.#s.sessionApprovals.clear();
		try {
			this.#s.session.abortRetry();
			this.#s.session.abortCompaction();
			this.#s.session.abortBranchSummary();
			this.#s.session.abortBash();
			this.#s.agent.abort();
		} catch {
			// Dispose must succeed even if an abort hook throws.
		}

		this.#s.extensionRunner.invalidate(
			"This extension ctx is stale after session replacement or reload. Do not use a captured Nycode or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
		);
		this.disconnectFromAgent();
		this.#s.unsubscribeWritesLost?.();
		this.#s.unsubscribeWritesLost = undefined;
		this.#s.eventListeners = [];
		void this.#s.sessionManager.flushMirror();
		this.#s.dispatch.cancelIdleReapTimer();
		this.#s.idleCompaction.onSessionSwitch();
		this.#s.idleCompaction.dispose();
		this.#s.precompute.dispose();
		if (this.#s.compactUpToHandler && getCompactUpToHandler() === this.#s.compactUpToHandler) {
			setCompactUpToHandler(undefined);
		}
		this.#s.compactUpToHandler = undefined;
		if (this.#s.cacheWarmer) {
			this.#s.cacheWarmer.onWarmed = undefined;
			this.#s.cacheWarmer.onIdleStopped = undefined;
			this.#s.cacheWarmer.cancel();
		}
		if (this.#s.managedMaxBudgetEnv) {
			if (this.#s.previousMaxBudgetEnv === undefined) {
				delete process.env.NYCODE_MAX_BUDGET_USD;
			} else {
				process.env.NYCODE_MAX_BUDGET_USD = this.#s.previousMaxBudgetEnv;
			}
			this.#s.managedMaxBudgetEnv = false;
		}
		if (this.#s.sandboxRuntime) {
			const runtime = this.#s.sandboxRuntime;
			this.#s.sandboxRuntime = undefined;
			if (getActiveSandboxRuntime() === runtime) {
				setActiveSandboxRuntime(undefined);
			}
			// Best effort: a failed close leaves temp dirs that the runtime's process-exit hook removes.
			runtime.dispose().catch(() => {});
		}
		this.#s.sessionManager.dispose();
		cleanupSessionResources(this.#s.session.sessionId);
		if (this.#s.requestSessionId !== this.#s.session.sessionId) cleanupSessionResources(this.#s.requestSessionId);
	}

	/** Disconnect from agent events during disposal. */
	disconnectFromAgent(): void {
		if (this.#s.unsubscribeAgent) {
			this.#s.unsubscribeAgent();
			this.#s.unsubscribeAgent = undefined;
		}
	}
}
