import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { StructuredOutputJudge } from "vitest-evals";
import { createNycodeCodingAgentHarness } from "../src/harness.ts";

interface AuditEvalSpec {
	readonly achado: number;
	readonly file: string;
	readonly suitePrefix: string;
	readonly requiredMarkers: readonly string[];
	readonly expectedTools: readonly string[];
}

const EVALS_DIR = resolve(import.meta.dirname, "../evals");

// Only the Round 2 suite lives on this branch: the Round 1 paired suites are not part of this tree.
const AUDIT_EVAL_SPECS: readonly AuditEvalSpec[] = [
	{
		achado: 26,
		file: "compaction-algorithmic-fallback.eval.ts",
		suitePrefix: "compaction-algorithmic-fallback",
		requiredMarkers: [
			"Round 2 Achado 06",
			"charsPerToken",
			"algorithmic-fallback",
			"algorithmicFallback",
			"maxContextTokens",
			"ERR_TAX_ROUNDING_499",
		],
		expectedTools: ["read", "edit", "grep"],
	},
];

const RELATIVE_JS_IMPORT_RE = /from\s+["']\.\.?\/[^"']+\.js["']/;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(/;
const EXPLICIT_ANY_RE = /:\s*any\b|\bas\s+any\b|<any>/;
const NON_ERASABLE_TS_RE = /^\s*(?:export\s+)?(?:const\s+)?(?:enum|namespace)\s+/m;
const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe("Extension audit Class B paired eval suites (Round 2 Achado 06)", () => {
	it("covers the Round 2 Class B Achado without gaps or duplicates", () => {
		expect(AUDIT_EVAL_SPECS).toHaveLength(1);
		expect(AUDIT_EVAL_SPECS.map((spec) => spec.achado)).toEqual([26]);
		const uniqueFiles = new Set(AUDIT_EVAL_SPECS.map((spec) => spec.file));
		expect(uniqueFiles.size).toBe(1);
	});

	it.each(AUDIT_EVAL_SPECS)("Achado $achado ($file) exists and follows describeEval + harness contracts", (spec) => {
		const filePath = resolve(EVALS_DIR, spec.file);
		expect(existsSync(filePath)).toBe(true);

		const source = readFileSync(filePath, "utf8");
		const lineCount = source.trimEnd().split(/\r?\n/).length;
		expect(lineCount).toBeLessThan(800);

		// Core vitest-evals + Nycode harness contracts
		expect(source).toContain('from "vitest-evals"');
		expect(source).toContain('from "../src/harness.ts"');
		expect(source).toContain("describeEval(");
		expect(source).toContain("createNycodeCodingAgentHarness(");
		expect(source).toContain("judgeThreshold: null");

		// Paired baseline vs candidate coverage
		expect(source).toContain('"baseline"');
		expect(source).toContain('"candidate"');

		// Repository TypeScript and style invariants
		expect(source).not.toMatch(RELATIVE_JS_IMPORT_RE);
		expect(source).not.toMatch(DYNAMIC_IMPORT_RE);
		expect(source).not.toMatch(EXPLICIT_ANY_RE);
		expect(source).not.toMatch(NON_ERASABLE_TS_RE);
		expect(source).not.toMatch(EMOJI_RE);

		// Achado-specific domain coverage
		for (const marker of spec.requiredMarkers) {
			expect(source, `${spec.file} must reference "${marker}"`).toContain(marker);
		}
	});

	it.each(
		AUDIT_EVAL_SPECS,
	)("Achado $achado ($suitePrefix) builds valid paired baseline/candidate harnesses offline", (spec) => {
		const baselineHarness = createNycodeCodingAgentHarness({
			name: `${spec.suitePrefix}-baseline`,
			tools: [...spec.expectedTools],
			workspaceFiles: {
				".nycode/settings.json": JSON.stringify({ variant: "baseline" }),
			},
		});
		const candidateHarness = createNycodeCodingAgentHarness({
			name: `${spec.suitePrefix}-candidate`,
			tools: [...spec.expectedTools],
			workspaceFiles: {
				".nycode/settings.json": JSON.stringify({ variant: "candidate" }),
			},
		});

		expect(baselineHarness.name).toBe(`${spec.suitePrefix}-baseline`);
		expect(candidateHarness.name).toBe(`${spec.suitePrefix}-candidate`);
		expect(typeof baselineHarness.run).toBe("function");
		expect(typeof candidateHarness.run).toBe("function");

		const judge = StructuredOutputJudge({
			expected: { variant: "candidate" },
			match: "strict",
			allowExtras: true,
		});
		expect(judge.name).toBeTruthy();
	});
});
