/** Upper bound for one OAuth endpoint request, body included. */
export const OAUTH_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Signal for one OAuth endpoint request: aborts when the caller's signal does or after the timeout, so a stalled
 * endpoint cannot hold a login or refresh open.
 */
export function oauthRequestSignal(signal?: AbortSignal, timeoutMs: number = OAUTH_REQUEST_TIMEOUT_MS): AbortSignal {
	const timeout = AbortSignal.timeout(timeoutMs);
	return signal ? AbortSignal.any([timeout, signal]) : timeout;
}
