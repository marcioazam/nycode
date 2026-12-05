// Property tests of `ensureUniqueToolCallIds`: providers may repeat, pad or omit tool call ids.

import type { AssistantMessage } from "@nycode/ai";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ensureUniqueToolCallIds, MAX_TOOL_CALL_ID_LENGTH } from "../../src/index.ts";
import { createAssistantMessage } from "../agent-loop/scripted-loop-fixtures.ts";

function messageWithIds(ids: readonly string[]): AssistantMessage {
	return createAssistantMessage(
		ids.map((id) => ({ type: "toolCall" as const, id, name: "echo", arguments: {} })),
		"toolUse",
	);
}

function idsOf(message: AssistantMessage): string[] {
	return message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
}

// Short ids from a small alphabet, so repeats, padding and `_dupN` look-alikes are common.
const id = fc.oneof(
	fc.constantFrom("", " ", "a", " a", "a ", "a_dup1", "b", "call_1"),
	fc.string({ unit: fc.constantFrom("a", "b", "_", " ", "-", "1"), maxLength: 6 }),
	fc.string({ minLength: 41, maxLength: 60 }),
);

describe("ensureUniqueToolCallIds properties", () => {
	it("gives every call a non-empty id unique in the batch and unused by earlier turns", () => {
		fc.assert(
			fc.property(fc.array(id, { maxLength: 8 }), fc.uniqueArray(id, { maxLength: 4 }), (ids, earlier) => {
				const dispatched = new Set(earlier);
				const result = idsOf(ensureUniqueToolCallIds(messageWithIds(ids), dispatched));

				expect(result).toHaveLength(ids.length);
				expect(new Set(result).size).toBe(result.length);
				for (const [index, value] of result.entries()) {
					expect(value.trim().length).toBeGreaterThan(0);
					expect(earlier).not.toContain(value);
					expect(dispatched.has(value)).toBe(true);
					// A rewritten id stays within the limit; a kept one is the provider's id, trimmed.
					if (value !== ids[index]?.trim()) expect(value.length).toBeLessThanOrEqual(MAX_TOOL_CALL_ID_LENGTH);
				}
			}),
		);
	});

	it("returns the same message when every id is already well-formed and unique", () => {
		const wellFormed = fc.uniqueArray(fc.string({ unit: fc.constantFrom("a", "b", "_", "1"), minLength: 1 }), {
			maxLength: 8,
		});
		fc.assert(
			fc.property(wellFormed, (ids) => {
				const message = messageWithIds(ids);
				expect(ensureUniqueToolCallIds(message, new Set())).toBe(message);
			}),
		);
	});
});
