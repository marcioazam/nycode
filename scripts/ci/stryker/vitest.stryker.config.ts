import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config.ts";

// Copied next to packages/coding-agent/vitest.config.ts by `run-static.sh mutation-ts`.
// Only the tests that exercise the mutated files run: the permission guard and the completion gate.
export default mergeConfig(
	baseConfig,
	defineConfig({
		test: {
			include: [
				"test/core/permissions/guard/**/*.test.ts",
				"test/extensions/completion-gate/**/*.test.ts",
			],
			// Stryker runs the test files in one process, so tests that set global gate state (bypass, policy cache,
			// settings) leak into each other and fail its initial run, which aborts it: only the pure guard tests run.
			// The wall-clock size-limit test also fails on instrumented code.
			exclude: ["test/core/permissions/guard/pathological-inputs.test.ts"],
			reporters: ["dot"],
		},
	}),
);
