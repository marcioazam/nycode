import { type ClientIdentity, NYCODE_ATTRIBUTION } from "@nycode/ai";
import { VERSION } from "../../config.ts";

/**
 * How Nycode's requests identify it to providers: a detailed `User-Agent` with Nycode's version, and attribution to Nycode as a
 * CLI agent.
 */
export function getClientIdentity(): ClientIdentity {
	return {
		userAgent: "detailed",
		version: VERSION,
		attribution: NYCODE_ATTRIBUTION,
	};
}
