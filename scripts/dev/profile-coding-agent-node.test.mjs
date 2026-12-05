import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runTuiBenchmarkRun, startupReadyMarker } from "./profile-coding-agent-node.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../..");

function createFakeChild(scriptBody) {
	const dir = mkdtempSync(join(tmpdir(), "nycode-profile-tui-test-"));
	const scriptPath = join(dir, "fake-cli.mjs");
	writeFileSync(scriptPath, scriptBody, "utf8");
	return {
		dir,
		command: { executable: process.execPath, args: [scriptPath] },
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

function baseOptions() {
	return {
		mode: "tui",
		bundle: false,
		runs: 1,
		warmup: 0,
		profileDir: undefined,
		label: "tui-startup",
		offline: true,
		build: false,
		runtime: "node",
		agentDir: undefined,
		isolatedAgentDir: false,
		cpuProfile: false,
	};
}

test("TUI benchmark measures startup until readiness marker, excluding post-ready sleep and teardown", async () => {
	const fake = createFakeChild(`
process.stderr.write(${JSON.stringify(`${startupReadyMarker}\n`)});
setTimeout(() => {
	process.stderr.write("\\n--- Startup Timings: main ---\\n  interactiveMode.init: 12ms\\n  TOTAL: 25ms\\n------------------------------\\n\\n");
}, 250);
`);

	try {
		const result = await runTuiBenchmarkRun({
			runtime: "node",
			runIndex: 0,
			measuredIndex: 1,
			options: baseOptions(),
			profileDir: fake.dir,
			commandOverride: fake.command,
			stdio: ["ignore", "pipe", "pipe"],
		});

		const excludedMs = result.totalElapsedMs - result.elapsedMs;
		assert.ok(
			excludedMs >= 200,
			`Expected elapsedMs (${result.elapsedMs.toFixed(1)}ms) to exclude 250ms post-ready delay (total=${result.totalElapsedMs.toFixed(1)}ms, excluded=${excludedMs.toFixed(1)}ms)`,
		);
		assert.ok(result.teardownMs >= 200);
		assert.equal(result.timings.get("interactiveMode.init"), 12);
		assert.equal(result.timings.get("TOTAL"), 25);
	} finally {
		fake.cleanup();
	}
});

test("TUI benchmark recognizes readiness marker split across stderr chunks", async () => {
	const midpoint = Math.floor(startupReadyMarker.length / 2);
	const firstHalf = startupReadyMarker.slice(0, midpoint);
	const secondHalf = `${startupReadyMarker.slice(midpoint)}\n`;
	const fake = createFakeChild(`
process.stderr.write(${JSON.stringify(firstHalf)});
setTimeout(() => {
	process.stderr.write(${JSON.stringify(secondHalf)});
	setTimeout(() => process.exit(0), 250);
}, 10);
`);

	try {
		const result = await runTuiBenchmarkRun({
			runtime: "node",
			runIndex: 0,
			measuredIndex: 1,
			options: baseOptions(),
			profileDir: fake.dir,
			commandOverride: fake.command,
			stdio: ["ignore", "pipe", "pipe"],
		});

		const excludedMs = result.totalElapsedMs - result.elapsedMs;
		assert.ok(
			excludedMs >= 200,
			`Expected split-chunk ready elapsedMs (${result.elapsedMs.toFixed(1)}ms) to exclude 250ms delay (total=${result.totalElapsedMs.toFixed(1)}ms, excluded=${excludedMs.toFixed(1)}ms)`,
		);
		assert.ok(result.teardownMs >= 200);
	} finally {
		fake.cleanup();
	}
});

test("TUI benchmark rejects child that exits without emitting readiness marker", async () => {
	const fake = createFakeChild(`
process.stderr.write("--- Startup Timings: main ---\\n  TOTAL: 10ms\\n------------------------------\\n");
`);

	try {
		await assert.rejects(
			() =>
				runTuiBenchmarkRun({
					runtime: "node",
					runIndex: 0,
					measuredIndex: 1,
					options: baseOptions(),
					profileDir: fake.dir,
					commandOverride: fake.command,
					stdio: ["ignore", "pipe", "pipe"],
				}),
			/readiness marker/i,
		);
	} finally {
		fake.cleanup();
	}
});

test("coding-agent main.ts emits startup readiness marker after interactiveMode.init and before 150ms sleep", () => {
	const mainSource = readFileSync(join(repoRoot, "packages", "coding-agent", "src", "main.ts"), "utf8");
	const benchmarkStart = mainSource.indexOf("if (startupBenchmark) {");
	assert.notEqual(benchmarkStart, -1, "Expected startupBenchmark block in main.ts");
	const benchmarkBlock = mainSource.slice(benchmarkStart, benchmarkStart + 800);
	const initTimeIndex = benchmarkBlock.indexOf('time("interactiveMode.init")');
	const markerIndex = benchmarkBlock.indexOf(startupReadyMarker);
	const sleepIndex = benchmarkBlock.indexOf("setTimeout(resolve, 150)");
	assert.notEqual(initTimeIndex, -1, 'Expected time("interactiveMode.init") in startupBenchmark block');
	assert.notEqual(markerIndex, -1, `Expected ${startupReadyMarker} in startupBenchmark block`);
	assert.notEqual(sleepIndex, -1, "Expected 150ms sleep in startupBenchmark block");
	assert.ok(
		initTimeIndex < markerIndex && markerIndex < sleepIndex,
		"Expected readiness marker to be emitted after interactiveMode.init() and before the 150ms sleep",
	);
});
