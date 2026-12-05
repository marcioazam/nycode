// Tests of the control channel's crossings (slice 10 §3): errors cross as `{ message, code?, reason? }` and back, a
// reload report with its errors and parked causes.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ChordError, isChordError } from "../../../../src/data/index.ts";
import {
	controlOf,
	crossed,
	crossedReport,
	envelope,
	uncrossed,
	uncrossedReport,
} from "../../../../src/node/workers/coordination/control.ts";

describe("errors", () => {
	it("cross as message, code and reason, never a stack or cause; come back as ChordErrors when they had a code", () => {
		const chord = new ChordError({ code: "unavailable", message: "gone" }, { cause: new Error("inner") });
		expect(crossed(chord)).toEqual({ message: "gone", code: "unavailable" });
		expect(crossed(new Error("plain"))).toEqual({ message: "plain" });
		expect(crossed("text")).toEqual({ message: "text" });
		const back = uncrossed({ message: "gone", code: "released", reason: "closed" });
		expect(isChordError(back, "released") && back.reason).toBe("closed");
		expect(uncrossed({ message: "odd", code: "no-such-code" })).toMatchObject({ message: "odd" });
	});

	it("crosses a report's failures and parked causes and back", () => {
		const report = crossedReport({
			plugins: { added: ["@a/x"], changed: [], removed: [] },
			failed: [{ plugin: "@a/y", error: new Error("broken") }],
			objects: [
				{ object: "a.one", kind: "restarted" },
				{
					object: "a.two",
					kind: "parked",
					cause: { kind: "waiting", error: new ChordError({ code: "unavailable", message: "w" }) },
				},
			],
		});
		expect(JSON.parse(JSON.stringify(report))).toEqual(report);
		const back = uncrossedReport(report);
		expect(back.failed[0]!.error).toBeInstanceOf(Error);
		expect(back.objects[1]).toMatchObject({
			kind: "parked",
			cause: { kind: "waiting", error: { code: "unavailable" } },
		});
	});
});

describe("envelopes", () => {
	it("tells control messages from anything else on the channel", () => {
		expect(controlOf(envelope({ kind: "started" }))).toEqual({ kind: "started" });
		expect(controlOf(new Uint8Array(1))).toBeUndefined();
		expect(controlOf({ kind: "started" })).toBeUndefined();
	});
});

describe("crossing properties", () => {
	it("a ChordError round-trips with its code, reason and message, whatever the message", () => {
		fc.assert(
			fc.property(fc.string(), (message) => {
				const error = new ChordError({ code: "released", reason: "closed", message });
				const back = uncrossed(crossed(error));
				return isChordError(back, "released") && back.reason === "closed" && back.message === message;
			}),
		);
	});

	it("uncrossed never throws for any crossed shape: an unknown code or reason comes back a plain Error", () => {
		fc.assert(
			fc.property(
				fc.string(),
				fc.option(fc.string(), { nil: undefined }),
				fc.option(fc.string(), { nil: undefined }),
				(message, code, reason) => {
					const back = uncrossed({
						message,
						...(code === undefined ? {} : { code }),
						...(reason === undefined ? {} : { reason }),
					});
					return back instanceof Error && back.message === message;
				},
			),
		);
	});

	it("crossed never carries a stack or a cause, whatever the error", () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), (message, inner) => {
				const error = new Error(message, { cause: new Error(inner) });
				// A plain error crosses as its message alone: no code or reason key, so no room for a stack or a cause.
				return Object.keys(crossed(error)).length === 1 && crossed(error).message === message;
			}),
		);
	});
});
