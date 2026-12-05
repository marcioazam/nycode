// Regression for cache warming: the warmer stopped with "conversation context changed" because isCurrent required
// object identity, while the session projection recreates custom_message entries (e.g. claude-hook-context) with
// another timestamp. Messages now match by content; the timestamp never reaches the provider.
import { describe, expect, it } from "vitest";
import { nycodeSameContextMessage as same } from "../../../../src/core/agent-session/sdk.ts";
import type { CustomMessage } from "../../../../src/core/session/messages.ts";

const content = "context";
const live: CustomMessage = {
	role: "custom",
	customType: "claude-hook-context",
	content,
	display: false,
	timestamp: 1,
};
const projected: CustomMessage = { ...live, details: undefined, timestamp: 2 };

describe("nycodeSameContextMessage", () => {
	it("accepts the same object", () => {
		expect(same(live, live)).toBe(true);
	});

	it("accepts equal content in distinct objects when only the timestamp differs", () => {
		expect(same(live, projected)).toBe(true);
		expect(
			same(
				{ role: "user", content: [{ type: "text", text: "a" }], timestamp: 1 },
				{ role: "user", content: [{ type: "text", text: "a" }], timestamp: 9 },
			),
		).toBe(true);
	});

	it("rejects changed content, role or details", () => {
		expect(same(live, { ...projected, content: [{ type: "text" as const, text: "context" }] })).toBe(false);
		expect(same(live, { ...projected, content: "other" })).toBe(false);
		// Deliberately off-shape input (a custom message carrying a user role): the negative case needs it.
		expect(same(live, { ...projected, role: "user" as const })).toBe(false);
		expect(same(live, { ...projected, details: { x: 1 } })).toBe(false);
	});

	it("rejects a missing message", () => {
		expect(same(live, undefined)).toBe(false);
		expect(same(undefined, live)).toBe(false);
	});
});
