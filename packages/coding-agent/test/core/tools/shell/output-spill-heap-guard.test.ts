import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import v8 from "node:v8";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { OutputAccumulator } from "../../../../src/core/tools/shell/output-accumulator.ts";

const execFileAsync = promisify(execFile);
let tempDir: string | undefined;

afterEach(() => {
	if (tempDir) {
		rmSync(tempDir, { recursive: true, force: true });
		tempDir = undefined;
	}
});

function forceGc(): () => void {
	v8.setFlagsFromString("--expose_gc");
	return vm.runInNewContext("gc") as () => void;
}

describe("Constrained-heap streaming spill and V8 SlicedString non-retention guards", () => {
	it("streams 160 MiB through OutputAccumulator inside a 128 MiB --max-old-space-size child without OOM", async () => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-heap-guard-"));
		const accumulatorModuleUrl = new URL("../../../../src/core/tools/shell/output-accumulator.ts", import.meta.url)
			.href;
		const runnerPath = join(tempDir, "heap-runner.mjs");
		writeFileSync(
			runnerPath,
			[
				`import { OutputAccumulator } from ${JSON.stringify(accumulatorModuleUrl)};`,
				`const spillDir = ${JSON.stringify(join(tempDir, "spill"))};`,
				"const acc = new OutputAccumulator({ maxBytes: 16 * 1024, maxLines: 200, maxSpillBytes: 2 * 1024 * 1024, tempFileDir: spillDir });",
				"global.gc();",
				"const baselineHeap = process.memoryUsage().heapUsed;",
				"const chunk = Buffer.alloc(64 * 1024, 0x61);",
				"chunk[chunk.length - 1] = 0x0a;",
				"// 2560 * 64 KiB = 160 MiB > 128 MiB V8 old-space ceiling",
				"for (let i = 0; i < 2560; i++) { acc.append(chunk); }",
				"acc.finish();",
				"const snap = acc.snapshot({ persistIfTruncated: true });",
				"await acc.closeTempFile();",
				"global.gc();",
				"const finalHeap = process.memoryUsage().heapUsed;",
				"process.stdout.write(JSON.stringify({ deltaBytes: finalHeap - baselineHeap, totalBytes: snap.truncation.totalBytes }));",
			].join("\n"),
			"utf-8",
		);

		const { stdout } = await execFileAsync(
			process.execPath,
			["--expose-gc", "--max-old-space-size=128", resolve(runnerPath)],
			{ timeout: 25_000 },
		);
		const report = JSON.parse(stdout) as { deltaBytes: number; totalBytes: number };
		expect(report.totalBytes).toBe(2560 * 64 * 1024);
		expect(report.deltaBytes).toBeLessThan(48 * 1024 * 1024);
	});

	it("detaches retained snapshot strings so multi-megabyte source buffers are reclaimed by GC", async () => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-sliced-string-"));
		const gc = forceGc();
		const acc = new OutputAccumulator({
			maxBytes: 1024,
			maxLines: 20,
			maxSpillBytes: 64 * 1024,
			tempFileDir: join(tempDir, "spill"),
		});

		let weakLargeRef: WeakRef<object> | undefined;
		(() => {
			const holder = { payload: Buffer.alloc(8 * 1024 * 1024, 0x62) };
			holder.payload[holder.payload.length - 1] = 0x0a;
			weakLargeRef = new WeakRef(holder);
			acc.append(holder.payload);
		})();

		acc.finish();
		const retainedContent = acc.snapshot({ persistIfTruncated: true }).content;
		await acc.closeTempFile();
		expect(retainedContent.length).toBeGreaterThan(0);

		for (let attempt = 0; attempt < 5; attempt++) {
			gc();
			await new Promise((resolveFn) => setTimeout(resolveFn, 10));
			if (weakLargeRef?.deref() === undefined) break;
		}
		expect(weakLargeRef?.deref()).toBeUndefined();
	});
});
