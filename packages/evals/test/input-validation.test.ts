import { isAbsolute, join, sep } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseId, relativeInside } from "../src/input-validation.ts";

describe("parseId (S03R1-1)", () => {
	it("accepts UID/GID 0 for artifact ownership when allowZero is enabled", () => {
		const env = { NYCODE_EVAL_ARTIFACT_UID: "0", NYCODE_EVAL_ARTIFACT_GID: "0" };
		expect(parseId("NYCODE_EVAL_ARTIFACT_UID", { allowZero: true, env })).toBe(0);
		expect(parseId("NYCODE_EVAL_ARTIFACT_GID", { allowZero: true, env })).toBe(0);
	});

	it("rejects UID/GID 0 for the sandbox user by default", () => {
		const env = { NYCODE_EVAL_SANDBOX_UID: "0", NYCODE_EVAL_SANDBOX_GID: "0" };
		expect(() => parseId("NYCODE_EVAL_SANDBOX_UID", { env })).toThrow(/positive integer/);
		expect(() => parseId("NYCODE_EVAL_SANDBOX_GID", { env })).toThrow(/positive integer/);
	});

	it("accepts positive integer IDs and rejects empty, negative, or non-integer values", () => {
		expect(parseId("NYCODE_EVAL_SANDBOX_UID", { env: { NYCODE_EVAL_SANDBOX_UID: "65532" } })).toBe(65532);
		expect(parseId("NYCODE_EVAL_ARTIFACT_UID", { allowZero: true, env: { NYCODE_EVAL_ARTIFACT_UID: "1000" } })).toBe(
			1000,
		);
		for (const invalid of [undefined, "", " ", "-1", "1.5", "abc", "1e2"]) {
			expect(() =>
				parseId("NYCODE_EVAL_ARTIFACT_UID", { allowZero: true, env: { NYCODE_EVAL_ARTIFACT_UID: invalid } }),
			).toThrow();
		}
	});
});

describe("relativeInside", () => {
	const root = "/repo/packages/evals";

	it("returns the path relative to the root, whether given relative or absolute", () => {
		expect(relativeInside(root, "evals/docs/a.ts")).toBe("evals/docs/a.ts");
		expect(relativeInside(root, `${root}/evals/a.ts`)).toBe("evals/a.ts");
		expect(relativeInside(root, "evals/../src/a.ts")).toBe("src/a.ts");
		expect(relativeInside(root, ".")).toBe("");
	});

	it("accepts a name that merely starts with two dots", () => {
		expect(relativeInside(root, "..hidden.ts")).toBe("..hidden.ts");
	});

	it("rejects paths that leave the root", () => {
		expect(relativeInside(root, "..")).toBeUndefined();
		expect(relativeInside(root, "../coding-agent/a.ts")).toBeUndefined();
		expect(relativeInside(root, "evals/../../a.ts")).toBeUndefined();
		expect(relativeInside(root, "/tmp/a.ts")).toBeUndefined();
	});
});

// Fixed seed: a failing case reproduces on every run.
const PROPERTY = { seed: 20261202, numRuns: 200 } as const;

describe("parseId properties", () => {
	const env = (value: string) => ({ ID: value });

	it("round-trips every positive safe integer written in decimal", () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (id) => {
				expect(parseId("ID", { env: env(String(id)) })).toBe(id);
				expect(parseId("ID", { allowZero: true, env: env(String(id)) })).toBe(id);
			}),
			PROPERTY,
		);
	});

	it("rejects anything that is not plain decimal digits", () => {
		fc.assert(
			fc.property(
				fc.string().filter((value) => !/^\d+$/.test(value)),
				(value) => {
					expect(() => parseId("ID", { allowZero: true, env: env(value) })).toThrow(
						"must be a non-negative integer",
					);
				},
			),
			PROPERTY,
		);
	});

	it("rejects digit strings past the safe integer range", () => {
		fc.assert(
			fc.property(fc.bigInt({ min: BigInt(Number.MAX_SAFE_INTEGER) + 1n, max: 10n ** 30n }), (id) => {
				expect(() => parseId("ID", { env: env(String(id)) })).toThrow("must be a positive integer");
			}),
			PROPERTY,
		);
	});
});

describe("relativeInside properties", () => {
	const root = "/repo/packages/evals";
	const segments = fc.array(fc.stringMatching(/^[a-z0-9_-]{1,8}$/), { minLength: 1, maxLength: 5 });

	it("returns the same relative path for a path below the root, given relative or absolute", () => {
		fc.assert(
			fc.property(segments, (parts) => {
				const below = join(...parts);
				expect(relativeInside(root, below)).toBe(below);
				expect(relativeInside(root, join(root, below))).toBe(below);
			}),
			PROPERTY,
		);
	});

	it("rejects a path that climbs out of the root", () => {
		fc.assert(
			fc.property(segments, (parts) => {
				expect(relativeInside(root, join("..", ...parts))).toBeUndefined();
				expect(relativeInside(root, join("/elsewhere", ...parts))).toBeUndefined();
			}),
			PROPERTY,
		);
	});

	it("never answers with a path that leaves the root, whatever the input", () => {
		fc.assert(
			fc.property(fc.string(), (path) => {
				const inside = relativeInside(root, path);
				if (inside === undefined) return;
				expect(inside).not.toBe("..");
				expect(inside.startsWith(`..${sep}`)).toBe(false);
				expect(isAbsolute(inside)).toBe(false);
			}),
			PROPERTY,
		);
	});
});
