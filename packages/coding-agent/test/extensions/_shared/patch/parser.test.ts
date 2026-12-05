// OpenCode audit finding 17: the `*** Begin Patch` parser of the apply_patch tool.
import { describe, expect, it } from "vitest";
import { parsePatch } from "../../../../src/extensions/_shared/patch/parser.ts";

const wrap = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;

describe("parsePatch", () => {
	it("parses add, update with a move, and delete in one patch", () => {
		const ops = parsePatch(
			wrap(
				[
					"*** Add File: a.txt",
					"+one",
					"+",
					"+three",
					"*** Update File: b.ts",
					"*** Move to: c.ts",
					"@@ function f() {",
					" keep",
					"-old",
					"+new",
					"*** End of File",
					"*** Delete File: d.txt",
				].join("\n"),
			),
		);
		expect(ops).toEqual([
			{ kind: "add", path: "a.txt", lines: ["one", "", "three"] },
			{
				kind: "update",
				path: "b.ts",
				moveTo: "c.ts",
				chunks: [
					{
						anchor: "function f() {",
						atEnd: true,
						lines: [
							{ kind: "keep", text: "keep" },
							{ kind: "del", text: "old" },
							{ kind: "add", text: "new" },
						],
					},
				],
			},
			{ kind: "delete", path: "d.txt" },
		]);
	});

	it("accepts CRLF patch text and a first hunk without @@", () => {
		const ops = parsePatch("*** Begin Patch\r\n*** Update File: a\r\n-x\r\n+y\r\n*** End Patch\r\n");
		expect(ops).toMatchObject([
			{ kind: "update", chunks: [{ anchor: undefined, lines: [{ kind: "del" }, { kind: "add" }] }] },
		]);
	});

	it("keeps an empty line between hunk lines as context and drops one before the next operation", () => {
		const [op] = parsePatch(wrap("*** Update File: a\n-x\n\n-y\n\n*** Delete File: b"));
		expect(op).toMatchObject({
			chunks: [{ lines: [{ kind: "del" }, { kind: "keep", text: "" }, { kind: "del" }] }],
		});
	});

	it("allows a bare move with no hunks", () => {
		expect(parsePatch(wrap("*** Update File: a\n*** Move to: b"))).toEqual([
			{ kind: "update", path: "a", moveTo: "b", chunks: [] },
		]);
	});

	it.each([
		["a missing Begin line", "*** Update File: a\n-x\n+y\n*** End Patch", 'the first line must be "*** Begin Patch"'],
		["a missing End line", "*** Begin Patch\n*** Delete File: a", 'the last line must be "*** End Patch"'],
		["no operations", "*** Begin Patch\n*** End Patch", "contains no operations"],
		["an unknown header", wrap("*** Frobnicate File: a"), "Invalid patch line 2"],
		["text outside an operation", wrap("hello"), "Invalid patch line 2"],
		["an update without hunks", wrap("*** Update File: a"), "has no hunks"],
		["a header without a path", wrap("*** Delete File: "), "needs a path"],
		["a bad hunk line", wrap("*** Update File: a\n?x"), 'a hunk line must start with " ", "-" or "+"'],
		["an empty hunk", wrap("*** Update File: a\n@@ x\n@@ y\n-a"), "an empty hunk"],
		["End of File outside a hunk", wrap("*** Update File: a\n*** End of File"), "outside a hunk"],
		["an added line without +", wrap("*** Add File: a\n+x\ny"), "Invalid patch line 4"],
	])("rejects %s", (_name, text, message) => {
		expect(() => parsePatch(text)).toThrow(message);
	});
});
