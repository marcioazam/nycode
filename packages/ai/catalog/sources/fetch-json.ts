/** Upstream catalogs are a few MB; a minute covers a slow link and stops a stalled one from hanging `npm run build`. */
const FETCH_TIMEOUT_MS = 60_000;

/**
 * GET a JSON document. The timeout covers connecting and reading the body.
 * The shape of the result is the caller's assumption about the upstream API.
 */
export async function fetchJson<T>(url: string, label: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<T> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
		if (!response.ok) throw new Error(`${label} returned ${response.status}`);
		return (await response.json()) as T;
	} catch (error) {
		if (error instanceof DOMException && error.name === "TimeoutError") {
			throw new Error(`${label} timed out after ${timeoutMs} ms`);
		}
		throw error;
	}
}
