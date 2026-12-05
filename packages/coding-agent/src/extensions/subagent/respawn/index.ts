/**
 * Foreground child respawn (zz-subagent-respawn.patch): when a child process dies or ends
 * in error, run.ts restarts it over the same persisted session so it resumes where it left off.
 * Pure decision helpers live here; the retry loop and spawn live in run.ts.
 * Any exception while deciding falls back to no respawn.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { abortRecoveryInput, planAbortRecovery } from "../../../core/subagent/abort-recovery.ts";
import type { StopCategory } from "../fleet/types.ts";

export const MAX_RESPAWNS = 2;
const DEFAULT_RESPAWN_DELAY_MS = 60_000;
/** Backoff before the 1st and 2nd respawn; NYCODE_SUBAGENT_RESPAWN_DELAY_MS overrides both (tests). */
const DELAYS_MS: readonly number[] = [20_000, DEFAULT_RESPAWN_DELAY_MS];
/** Quota/billing errors: restarting spends nothing back, so they are both non-retryable and their own stop category. */
const USAGE_LIMIT = /insufficient_quota|billing|quota exceeded|out of budget|usage limit/i;
/** Credential and permission errors. */
const AUTH = /authentication_error|invalid_api_key|permission_error|no api key found/i;
/** Rate limiting: transient, so retryable — but the category names the run lost to it when retries run out. */
const RATE_LIMIT = /rate.?limit|too many requests|\b429\b/i;
/** Deterministic request/module errors no restart fixes. */
const REQUEST_FATAL =
	/invalid_request_error|model "[^"]*" not found|ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_INVALID_MODULE_SPECIFIER/i;
/** Deterministic errors that restarting cannot fix (quota, billing, auth, bad request, missing model or module). */
const NON_RETRYABLE = new RegExp([USAGE_LIMIT, AUTH, REQUEST_FATAL].map((r) => r.source).join("|"), "i");

/** Structured stop reason of a finished run (G6): the same patterns that decide a respawn, plus rate limiting. */
export function categorizeStop(rec: {
	state: string;
	error?: string | undefined;
	stoppedBy?: string | undefined;
}): StopCategory {
	if (rec.state === "cancelled" || rec.stoppedBy !== undefined) return "aborted";
	if (rec.state !== "failed") return "ok";
	const text = rec.error ?? "";
	if (USAGE_LIMIT.test(text)) return "usage_limit";
	if (AUTH.test(text)) return "auth";
	if (RATE_LIMIT.test(text)) return "rate_limit";
	return "crash";
}

type Env = Record<string, string | undefined>;
interface Msg {
	role?: string | undefined;
	stopReason?: string | undefined;
	errorMessage?: string | undefined;
	content?: unknown;
}

export interface RespawnInput {
	wasAborted: boolean;
	stopBy?: string | undefined;
	partial?: boolean | undefined;
	/** Respawns already performed. */
	attempts: number;
	/** Raw close exit code; null means terminated by signal (OOM, kill). */
	exitCode: number | null;
	/** Messages from this attempt only. */
	messages: Msg[];
	stderr?: string | undefined;
	env?: Env | undefined;
	/** Reserves one run from the lane budget; an error string means budget exhausted. Called last. */
	claimBudget?: (() => string | undefined) | undefined;
}

const oneLine = (text: string, max: number): string => text.replace(/\s+/g, " ").trim().slice(0, max);

/** Reason (<=200 chars) to respawn, or undefined to preserve the current stop behavior. */
export function shouldRespawn(i: RespawnInput): string | undefined {
	try {
		const env = i.env ?? process.env;
		if (i.wasAborted || i.stopBy || i.partial || env.NYCODE_SUBAGENT_RESPAWN === "0" || i.attempts >= MAX_RESPAWNS)
			return undefined;
		const last = [...i.messages].reverse().find((m) => m.role === "assistant");
		if (i.exitCode === 0 && last?.stopReason === "aborted") {
			const plan = planAbortRecovery(abortRecoveryInput(i.messages, last, i.attempts));
			return plan.kind === "recover" && !i.claimBudget?.() ? plan.reason : undefined;
		}
		let reason: string;
		if (i.exitCode !== 0) reason = `exit ${i.exitCode === null ? "by signal" : `code ${i.exitCode}`}`;
		else if (last?.stopReason === "error") reason = "error";
		else if (!last) reason = "no assistant message";
		else return undefined;
		// Only use the last turn's error when that turn errored: an ok turn followed by exit != 0 uses stderr.
		const detail =
			last?.stopReason === "error" && last.errorMessage ? last.errorMessage : (i.stderr ?? "").trim().slice(-300);
		// Check the whole stderr: the cause opens it, and a long /login help after it pushed it out of the 300-character tail.
		if (NON_RETRYABLE.test(`${last?.errorMessage ?? ""}\n${detail}\n${i.stderr ?? ""}`)) return undefined;
		if (i.claimBudget?.()) return undefined;
		return oneLine(detail ? `${reason}: ${detail}` : reason, 200);
	} catch {
		return undefined;
	}
}

export const respawnDelayMs = (attempt: number, env: Env = process.env): number => {
	const raw = env.NYCODE_SUBAGENT_RESPAWN_DELAY_MS?.trim();
	if (raw !== undefined && raw !== "") {
		const forced = Number(raw);
		if (Number.isFinite(forced) && forced >= 0) return forced;
	}
	return DELAYS_MS[attempt] ?? DEFAULT_RESPAWN_DELAY_MS;
};

/** Temporary session directory for the child; undefined (= stay on --no-session, no respawn) if creation fails. */
export function makeSessionDir(): string | undefined {
	try {
		return fs.mkdtempSync(path.join(os.tmpdir(), "nycode-fg-session-"));
	} catch {
		return undefined;
	}
}

/** Replace --no-session with a persisted session (same pattern as background.ts); mutates args in place. */
export function useSessionArgs(
	args: string[],
	sessionDir: string,
	id = `nycode-fg-${randomUUID().slice(0, 8)}`,
): string[] {
	const at = args.indexOf("--no-session");
	if (at !== -1) args.splice(at, 1, "--session-id", id, "--session-dir", sessionDir);
	return args;
}

/** Continuation task for a respawned child; prior conversation is reloaded from the session. */
export function respawnTask(reason: string): string {
	return `Your previous run of this task stopped unexpectedly (${oneLine(reason, 200)}). Your full prior conversation is loaded. Continue exactly where you stopped; do not repeat completed tool calls or side effects \u2014 inspect the current state (files, git status) first if unsure. Then finish the original task and give the handback it asked for.`;
}

/** Abortable delay; resolves true when aborted by the signal. */
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve(true);
		const onAbort = () => {
			clearTimeout(timer);
			resolve(true);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve(false);
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
