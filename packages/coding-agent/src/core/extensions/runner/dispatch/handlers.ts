import { hasCustomTiers, sortExtensionsByTier } from "../../isolation/tiers.ts";
import type { Extension, ExtensionContext, ExtensionError, ExtensionEvent } from "../../types.ts";

/** What the event dispatchers need from the runner; the runner builds one and keeps it in a `#` field. */
export interface DispatchHost {
	readonly extensions: Extension[];
	createContext(): ExtensionContext;
	/** Throws when the session this runner served was replaced. */
	assertActive(): void;
	emitError(error: ExtensionError): void;
}

/** The handlers of each extension for `event`, in dispatch order (tier order when any extension has a custom tier). */
export function snapshotEventHandlers(extensions: Extension[], event: ExtensionEvent["type"]) {
	const ordered = hasCustomTiers(extensions) ? sortExtensionsByTier(extensions) : extensions;
	return ordered.map((ext) => ({ ext, handlers: ext.handlers.get(event)?.slice() ?? [] }));
}

/** The one place a failure of an extension becomes an `ExtensionError` (`stack` is left out when there is none). */
export function toExtensionError(extensionPath: string, event: string, failure: unknown, prefix = ""): ExtensionError {
	if (failure instanceof Error) {
		return {
			extensionPath,
			event,
			error: `${prefix}${failure.message}`,
			...(failure.stack === undefined ? {} : { stack: failure.stack }),
		};
	}
	return { extensionPath, event, error: `${prefix}${String(failure)}` };
}
