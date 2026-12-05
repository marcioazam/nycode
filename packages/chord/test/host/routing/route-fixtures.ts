// The `telling` helper shared by the route tests (split from `route.test.ts` for the 800-line limit).

import type { Link } from "../../../src/link/index.ts";
import type { Resolved } from "../../support/links.ts";

/**
 * `resolved` whose `refused` and whose link's close by this host are told to `seen`, in order; `closed` runs right after
 * that close, as a close listener the resolver hears in the same step.
 */
export function telling(resolved: Resolved, seen: string[], closed?: () => void): Resolved {
	const { link } = resolved;
	const told: Link = {
		send: (message) => link.send(message),
		onMessage: (listener) => link.onMessage(listener),
		onClose: (listener) => link.onClose(listener),
		close: () => {
			seen.push("closed");
			link.close();
			closed?.();
		},
	};
	return { ...resolved, link: told, refused: () => seen.push("refused") };
}
