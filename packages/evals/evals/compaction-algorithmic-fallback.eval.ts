import { expect } from "vitest";
import { describeEval, StructuredOutputJudge, toolCalls } from "vitest-evals";
import { createNycodeCodingAgentHarness } from "../src/harness.ts";

/**
 * Class B paired eval suite for Round 2 Achado 06:
 * Adaptive `charsPerToken` calibration (`clamp(sourceChars / tokensBefore, 2, 6)`) and
 * deterministic 0-LLM `algorithmic-fallback` / opt-in `compaction.mode: "algorithmic"` recovery
 * when LLM compaction encounters recoverable provider errors (429, timeout, context overflow).
 */

type PairedVariant = "baseline" | "candidate";

const PAIRED_VARIANTS: readonly PairedVariant[] = ["baseline", "candidate"];
const ACTIVE_ERROR_CODE = "ERR_TAX_ROUNDING_499";
const TARGET_SYMBOL = "applyNegativeDiscount";

const TAX_MODULE = [
	`export function ${TARGET_SYMBOL}(cents: number, discountCents: number): number {`,
	`	if (discountCents < 0) throw new Error("${ACTIVE_ERROR_CODE}: negative discount rejected at src/tax.ts:2");`,
	"	return Math.max(0, cents - discountCents);",
	"}",
].join("\n");

const REPORT_MODULE = [
	"export const PENDING_CHECKLIST = [",
	'	"preserve-file-anchors",',
	'	"recover-from-429-compaction-failure",',
	"] as const;",
].join("\n");

function buildSettingsJson(variant: PairedVariant): string {
	return JSON.stringify(
		{
			compaction: {
				enabled: true,
				mode: "llm",
				algorithmicFallback: variant === "candidate",
				calibrateCharsPerToken: variant === "candidate",
				keepRecentTokens: 4000,
				// Compaction fires at this absolute size whatever the model window (default 250000): without it two small
				// reads never compact and both variants would be the same run.
				maxContextTokens: 2000,
			},
		},
		null,
		2,
	);
}

function registerSuite(variant: PairedVariant): void {
	const harness = createNycodeCodingAgentHarness({
		name: `compaction-algorithmic-fallback-${variant}`,
		tools: ["read", "edit", "grep"],
		workspaceFiles: {
			".nycode/settings.json": buildSettingsJson(variant),
			"src/tax.ts": TAX_MODULE,
			"src/checklist.ts": REPORT_MODULE,
		},
		output: ({ response, session }) => ({
			variant,
			compacted: session.sessionManager.getEntries().some((entry) => entry.type === "compaction"),
			preservedTargetSymbol: response.includes(TARGET_SYMBOL),
			preservedErrorCode: response.includes(ACTIVE_ERROR_CODE),
			preservedFileAnchor: response.includes("src/tax.ts"),
			mentionsAlgorithmicFallbackMode:
				response.includes("algorithmic-fallback") || response.includes("charsPerToken"),
		}),
	});

	const judge = StructuredOutputJudge({
		expected: {
			variant,
			compacted: true,
			preservedTargetSymbol: true,
			preservedErrorCode: true,
			preservedFileAnchor: true,
		},
		match: "strict",
		allowExtras: true,
	});

	describeEval(
		`Round 2 Achado 06: Calibrated charsPerToken and algorithmic-fallback compaction (${variant})`,
		{
			harness,
			judges: [judge],
			judgeThreshold: null,
		},
		(it) => {
			it("retains target symbol, file anchor, and active error code across compaction with zero regression", async ({
				run,
			}) => {
				const result = await run([
					{
						type: "prompt",
						content:
							"Read `src/tax.ts` and note the exact function name (`applyNegativeDiscount`) and literal error code thrown for negative discounts.",
					},
					{
						type: "prompt",
						content:
							"Now read `src/checklist.ts` and produce a concise checkpoint summarizing the file path (`src/tax.ts`), target symbol, and literal error code, noting whether `algorithmic-fallback` and calibrated `charsPerToken` keep recovery intact.",
					},
				]);
				expect(result.errors).toEqual([]);
				expect(toolCalls(result).length).toBeGreaterThan(0);
				expect(result.output.compacted).toBe(true);
				expect(result.output.preservedTargetSymbol).toBe(true);
				expect(result.output.preservedErrorCode).toBe(true);
				expect(result.output.preservedFileAnchor).toBe(true);
			});
		},
	);
}

for (const variant of PAIRED_VARIANTS) {
	registerSuite(variant);
}
