import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizePaste } from "../../src/line-editing/paste-sanitize.ts";

/** Calls of `charCodeAt`, the scan primitive of the C1 string pass, while `run` executes. */
function charCodeAtCalls(run: () => void): number {
	const charCodeAt = String.prototype.charCodeAt;
	let calls = 0;
	String.prototype.charCodeAt = function (this: string, index: number): number {
		calls++;
		return charCodeAt.call(this, index);
	};
	try {
		run();
	} finally {
		String.prototype.charCodeAt = charCodeAt;
	}
	return calls;
}

describe("sanitizePaste", () => {
	it("drops line breaks, expands tabs and removes terminal sequences", () => {
		assert.equal(sanitizePaste("a\r\nb\tc\x1b[31md\x1b]0;t\x07e\x1bPq\x1b\\f\u009b2Jg\u0085h\x7fi"), "ab    cdefghi");
	});

	it("removes a C1 string that holds other C1 introducers", () => {
		assert.equal(sanitizePaste("a\u009dx\u0090y\u009cb"), "ab");
		assert.equal(sanitizePaste("a\u0090x\u009dy\x07b"), "ab");
		assert.equal(sanitizePaste("a\u009dx\x1b\\b"), "ab");
	});

	it("keeps the text after an unterminated C1 string, without its introducers", () => {
		assert.equal(sanitizePaste("a\u009dxyz"), "axyz");
		assert.equal(sanitizePaste("a\u009dx\x1b[31my"), "axy");
	});

	// A run of introducers with no terminator was rescanned to the end from each one (quadratic).
	describe("reads a run of unterminated C1 strings a bounded number of times", () => {
		for (const introducer of ["\u0090", "\u0098", "\u009d", "\u009e", "\u009f"]) {
			it(JSON.stringify(introducer), () => {
				const run = (n: number) =>
					charCodeAtCalls(() => assert.equal(sanitizePaste(`${introducer.repeat(n)}tail`), "tail"));
				const small = run(20_000);
				const large = run(40_000);
				assert.ok(small < 4 * 20_000, `${small} reads for 20000`);
				assert.ok(large < 2.5 * small, `${small} reads for 20000, ${large} for 40000`);
			});
		}

		it("a barrier that is not a terminator blocks the introducers before it", () => {
			const unit = "\u009dx\x1b[31m";
			const run = (n: number) => charCodeAtCalls(() => assert.equal(sanitizePaste(unit.repeat(n)), "x".repeat(n)));
			assert.ok(run(40_000) < 2.5 * run(20_000));
		});
	});
});
