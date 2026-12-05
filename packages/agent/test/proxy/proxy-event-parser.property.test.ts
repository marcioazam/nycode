// Property tests of `parseProxyEvent`: the proxy server's `data:` payloads are untrusted input.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseProxyEvent } from "../../src/proxy/proxy-event-parser.ts";

const KNOWN_TYPES = [
	"start",
	"text_start",
	"text_delta",
	"text_end",
	"thinking_start",
	"thinking_delta",
	"thinking_end",
	"toolcall_start",
	"toolcall_delta",
	"toolcall_end",
	"done",
	"error",
] as const;

const FIELD_NAMES = [
	"contentIndex",
	"delta",
	"contentSignature",
	"id",
	"toolName",
	"toolCall",
	"reason",
	"usage",
	"errorMessage",
	"providerThinkingLevel",
] as const;

const usage = fc.record({
	input: fc.nat(),
	output: fc.nat(),
	cacheRead: fc.nat(),
	cacheWrite: fc.nat(),
	totalTokens: fc.nat(),
	cost: fc.record({
		input: fc.double({ noNaN: true, noDefaultInfinity: true }),
		output: fc.double({ noNaN: true, noDefaultInfinity: true }),
		cacheRead: fc.double({ noNaN: true, noDefaultInfinity: true }),
		cacheWrite: fc.double({ noNaN: true, noDefaultInfinity: true }),
		total: fc.double({ noNaN: true, noDefaultInfinity: true }),
	}),
});

/** The outcome of one parse, with any thrown value kept for the assertions. */
function outcomeOf(
	data: string,
): { kind: "event"; type: string } | { kind: "skipped" } | { kind: "thrown"; error: unknown } {
	try {
		const event = parseProxyEvent(data);
		return event === undefined ? { kind: "skipped" } : { kind: "event", type: event.type };
	} catch (error) {
		return { kind: "thrown", error };
	}
}

function expectMalformedError(error: unknown): void {
	expect(error).toBeInstanceOf(Error);
	expect(error instanceof Error ? error.message : "").toMatch(/^Malformed proxy event/);
}

describe("parseProxyEvent properties", () => {
	it("fails any text only with a malformed-event error", () => {
		fc.assert(
			fc.property(fc.string(), (data) => {
				const outcome = outcomeOf(data);
				if (outcome.kind === "thrown") expectMalformedError(outcome.error);
			}),
		);
	});

	it("keeps the type of a known event, skips an unknown one, and names the field of a wrong shape", () => {
		const payload = fc
			.tuple(
				fc.oneof(fc.constantFrom(...KNOWN_TYPES), fc.string()),
				fc.dictionary(fc.constantFrom(...FIELD_NAMES), fc.oneof(fc.jsonValue(), usage)),
			)
			.map(([type, fields]) => ({ ...fields, type }));
		fc.assert(
			fc.property(payload, (value) => {
				const outcome = outcomeOf(JSON.stringify(value));
				const known = KNOWN_TYPES.some((type) => type === value.type);
				if (outcome.kind === "thrown") {
					expect(known).toBe(true);
					expectMalformedError(outcome.error);
				} else if (outcome.kind === "skipped") {
					expect(known).toBe(false);
				} else {
					expect(outcome.type).toBe(value.type);
				}
			}),
		);
	});

	it("returns well-formed delta and done events as sent", () => {
		const delta = fc.record({
			type: fc.constantFrom("text_delta", "thinking_delta", "toolcall_delta"),
			contentIndex: fc.nat(),
			delta: fc.string(),
		});
		const done = fc.record({
			type: fc.constant("done"),
			reason: fc.constantFrom("stop", "length", "toolUse"),
			usage,
		});
		fc.assert(
			fc.property(fc.oneof(delta, done), (event) => {
				// Compared with the wire form: JSON turns -0 into 0.
				const data = JSON.stringify(event);
				expect(parseProxyEvent(data)).toEqual(JSON.parse(data));
			}),
		);
	});
});
