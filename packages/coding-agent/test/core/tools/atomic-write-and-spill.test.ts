import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWriteTool } from "../../../src/core/tools/file-mutation/write.ts";
import { createFindTool } from "../../../src/core/tools/search/find.ts";
import { OutputAccumulator } from "../../../src/core/tools/shell/output-accumulator.ts";
import { DEFAULT_MAX_BYTES } from "../../../src/core/tools/truncate.ts";
import { atomicWriteFile } from "../../../src/fs/atomic-write.ts";
import {
	ensureOutputDirSync,
	getOutputDir,
	sweepExpiredOutputFiles,
	writeOutputFile,
} from "../../../src/fs/output-files.ts";

let tempRoot: string | undefined;

afterEach(() => {
	if (tempRoot) {
		try {
			chmodSync(tempRoot, 0o700);
		} catch {
			// ignore
		}
		rmSync(tempRoot, { recursive: true, force: true });
		tempRoot = undefined;
	}
});

describe("atomicWriteFile, private 0o700 spill directory, TTL sweep, and spill error/size containment", () => {
	it("writes atomically while preserving file permissions, symlinks, and leaving no temp siblings", async () => {
		tempRoot = mkdtempSync(join(tmpdir(), "nycode-atomic-write-"));
		const realTarget = join(tempRoot, "real.sh");
		writeFileSync(realTarget, "#!/bin/sh\necho v1\n", { mode: 0o755 });
		chmodSync(realTarget, 0o755);

		const linkPath = join(tempRoot, "link.sh");
		symlinkSync(realTarget, linkPath);

		await atomicWriteFile(linkPath, "#!/bin/sh\necho v2\n");

		expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
		expect(readFileSync(realTarget, "utf-8")).toBe("#!/bin/sh\necho v2\n");
		if (process.platform !== "win32") {
			expect(statSync(realTarget).mode & 0o777).toBe(0o755);
		}
		expect(readdirSync(tempRoot).some((name) => name.includes(".nycode-tmp-"))).toBe(false);

		const writeTool = createWriteTool(tempRoot);
		await writeTool.execute("w1", { path: "nested/created.txt", content: "hello atomic" });
		expect(readFileSync(join(tempRoot, "nested/created.txt"), "utf-8")).toBe("hello atomic");
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"falls back to direct write when parent directory is read-only for an existing writable file",
		async () => {
			tempRoot = mkdtempSync(join(tmpdir(), "nycode-atomic-rodir-"));
			const subDir = join(tempRoot, "ro");
			mkdirSync(subDir);
			const target = join(subDir, "mounted.txt");
			writeFileSync(target, "initial", { mode: 0o644 });
			chmodSync(subDir, 0o555);
			try {
				await atomicWriteFile(target, "updated-in-place");
				expect(readFileSync(target, "utf-8")).toBe("updated-in-place");
			} finally {
				chmodSync(subDir, 0o755);
			}
		},
	);

	it("creates 0o700 per-UID spill dir, refuses symlinked dirs, and sweeps expired regular files only", async () => {
		tempRoot = mkdtempSync(join(tmpdir(), "nycode-spill-sweep-"));
		const outDir = getOutputDir(tempRoot);
		ensureOutputDirSync(outDir);
		if (process.platform !== "win32") {
			expect(lstatSync(outDir).mode & 0o777).toBe(0o700);
		}

		const symlinkDir = join(tempRoot, "evil-link");
		symlinkSync(outDir, symlinkDir);
		expect(() => ensureOutputDirSync(symlinkDir)).toThrow(/symlink/i);

		const oldFile = await writeOutputFile("old", ".log", "expired", outDir);
		const freshFile = await writeOutputFile("fresh", ".log", "keep", outDir);
		const outsideTarget = join(tempRoot, "outside.txt");
		writeFileSync(outsideTarget, "must-survive");
		const oldSec = (Date.now() - 40 * 24 * 60 * 60 * 1000) / 1000;
		utimesSync(oldFile, oldSec, oldSec);
		utimesSync(outsideTarget, oldSec, oldSec);
		symlinkSync(outsideTarget, join(outDir, "dangling-or-external-link.log"));

		const removed = await sweepExpiredOutputFiles({ dir: outDir });
		expect(removed).toBe(1);
		expect(() => statSync(oldFile)).toThrow();
		expect(readFileSync(freshFile, "utf-8")).toBe("keep");
		expect(readFileSync(outsideTarget, "utf-8")).toBe("must-survive");
	});

	it("caps disk spill at maxSpillBytes and contains WriteStream errors without crashing", async () => {
		tempRoot = mkdtempSync(join(tmpdir(), "nycode-accum-cap-"));
		const spillDir = ensureOutputDirSync(getOutputDir(tempRoot));

		const capped = new OutputAccumulator({
			maxBytes: 256,
			maxLines: 10,
			maxSpillBytes: 2048,
			tempFileDir: spillDir,
		});
		const chunk = Buffer.from(`${"a".repeat(500)}\n`, "utf-8");
		for (let i = 0; i < 10; i++) {
			capped.append(chunk);
		}
		capped.finish();
		const snap = capped.snapshot({ persistIfTruncated: true });
		await capped.closeTempFile();
		expect(snap.fullOutputFile?.kind).toBe("saved");
		const spilledText = readFileSync(snap.fullOutputFile?.kind === "saved" ? snap.fullOutputFile.path : "", "utf-8");
		expect(spilledText).toContain("[nycode: disk spill truncated at 2048 bytes]");
		expect(Buffer.byteLength(spilledText, "utf-8")).toBeLessThan(2200);

		// Simulate unopenable/symlinked spill directory: accumulator degrades gracefully without throwing.
		const brokenTarget = join(tempRoot, "not-a-dir");
		writeFileSync(brokenTarget, "file");
		const resilient = new OutputAccumulator({
			maxBytes: 128,
			maxLines: 5,
			tempFileDir: brokenTarget,
		});
		for (let i = 0; i < 10; i++) {
			resilient.append(chunk);
		}
		resilient.finish();
		const degradedSnap = resilient.snapshot({ persistIfTruncated: true });
		await resilient.closeTempFile();
		expect(degradedSnap.truncation.truncated).toBe(true);
		// The open failure arrives asynchronously; once the file is closed the result reports it.
		expect(resilient.snapshot().fullOutputFile?.kind).toBe("failed");
	});

	it("spills full untruncated find output to disk when byte cap is exceeded", async () => {
		tempRoot = mkdtempSync(join(tmpdir(), "nycode-find-spill-"));
		const manyPaths = Array.from({ length: 1200 }, (_, idx) => `deep/nested/module_${idx}_${"x".repeat(60)}.ts`);
		const findTool = createFindTool(tempRoot, {
			operations: {
				exists: () => true,
				glob: () => manyPaths,
			},
		});
		const result = await findTool.execute("f1", { pattern: "**/*.ts", limit: 2000 });
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		expect(Buffer.byteLength(manyPaths.join("\n"), "utf-8")).toBeGreaterThan(DEFAULT_MAX_BYTES);
		expect(text).toContain("Full output:");
		const fullPath = result.details?.fullOutputPath;
		expect(fullPath).toBeDefined();
		expect(readFileSync(fullPath!, "utf-8").split("\n")).toHaveLength(1200);
		rmSync(fullPath!, { force: true });
	});
});
