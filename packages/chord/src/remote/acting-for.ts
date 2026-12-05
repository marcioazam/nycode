// Whom a `hold` message acts for (§4): the principal and incarnation the sender's reference acts as, named on a
// route link only, whose child honours them; a hold sent on any other link carries neither.

import type { Caller } from "../host/call-context/ctx.ts";
import type { Message } from "../link/internal.ts";
import type { HostLink } from "./host-link.ts";

/** A `hold` message. */
type HoldMessage = Extract<Message, { readonly kind: "hold" }>;

/** A `hold` message's fields naming whom it acts for. */
export type ActingFor = Pick<HoldMessage, "principal" | "incarnation">;

const NOBODY: ActingFor = {};

/**
 * The fields of a `hold` message naming whom it acts for (`caller`): sent only on a route link, whose child honours
 * them (§4); none elsewhere.
 */
export function actingFor(link: HostLink, { principal, incarnation }: Caller): ActingFor {
	return link.role === "route" && principal !== undefined ? { principal, incarnation } : NOBODY;
}
