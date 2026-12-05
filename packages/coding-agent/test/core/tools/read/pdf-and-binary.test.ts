import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { deflateSync } from "node:zlib";
import type { TUI } from "@nycode/tui";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "../../../../src/core/extensions/types.ts";
import { createReadTool, createReadToolDefinition, formatNumberedLines } from "../../../../src/core/tools/read/read.ts";
import { MAX_PDF_PAGES_PER_CALL, parsePageRange, readPdfFile } from "../../../../src/core/tools/read/read-pdf.ts";
import { sniffBufferKind, sniffFileKind } from "../../../../src/fs/mime.ts";
import { ToolExecutionComponent } from "../../../../src/modes/interactive/components/tool-output/tool-execution.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

function buildSyntheticPdf(
	pages: Array<{ text?: string; compress?: boolean; rawStream?: Buffer; filter?: string }>,
): Buffer {
	const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
	const pageObjIds: number[] = [];
	let nextObjId = 3;

	const bodyObjs: Buffer[] = [];
	for (const page of pages) {
		const pageId = nextObjId++;
		const contentId = nextObjId++;
		pageObjIds.push(pageId);

		let streamData: Buffer;
		let filterDict = "";
		if (page.rawStream !== undefined) {
			streamData = page.rawStream;
			if (page.filter) filterDict = ` /Filter /${page.filter}`;
		} else {
			const ops = page.text ? `BT /F1 12 Tf (${page.text}) Tj ET` : "";
			const raw = Buffer.from(ops, "latin1");
			if (page.compress) {
				streamData = deflateSync(raw);
				filterDict = " /Filter /FlateDecode";
			} else {
				streamData = raw;
			}
		}

		bodyObjs.push(
			Buffer.from(`${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /Contents ${contentId} 0 R >>\nendobj\n`, "latin1"),
		);
		bodyObjs.push(
			Buffer.concat([
				Buffer.from(`${contentId} 0 obj\n<< /Length ${streamData.length}${filterDict} >>\nstream\n`, "latin1"),
				streamData,
				Buffer.from("\nendstream\nendobj\n", "latin1"),
			]),
		);
	}

	const kids = pageObjIds.map((id) => `${id} 0 R`).join(" ");
	chunks.push(Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "latin1"));
	chunks.push(Buffer.from(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`, "latin1"));
	chunks.push(...bodyObjs);
	chunks.push(Buffer.from("%%EOF\n", "latin1"));
	return Buffer.concat(chunks);
}

describe("mime sniffing (sniffBufferKind & sniffFileKind)", () => {
	const tempDir = mkdtempSync(join(tmpdir(), "nycode-mime-test-"));
	afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

	it("detects images, PDF, known binary magic, UTF-16 BOMs, UTF-32, null bytes, and control bytes", () => {
		expect(sniffBufferKind(Buffer.from("%PDF-1.7\n"))).toEqual({ kind: "pdf" });
		expect(sniffBufferKind(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02]))).toEqual({
			kind: "binary",
			reason: "ELF binary",
		});
		expect(sniffBufferKind(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]))).toEqual({
			kind: "binary",
			reason: "ZIP archive",
		});
		expect(sniffBufferKind(Buffer.from("SQLite format 3\0extra"))).toEqual({
			kind: "binary",
			reason: "SQLite database",
		});
		expect(sniffBufferKind(Buffer.from([0x1f, 0x8b, 0x08, 0x00]))).toEqual({
			kind: "binary",
			reason: "gzip archive",
		});
		expect(sniffBufferKind(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01]))).toEqual({
			kind: "binary",
			reason: "WebAssembly binary",
		});
		expect(sniffBufferKind(Buffer.from([0xfe, 0xed, 0xfa, 0xcf]))).toEqual({
			kind: "binary",
			reason: "Mach-O binary",
		});
		expect(sniffBufferKind(Buffer.from([0xff, 0xfe, 0x00, 0x00]))).toEqual({
			kind: "binary",
			reason: "UTF-32 LE",
		});
		expect(sniffBufferKind(Buffer.from([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]))).toEqual({
			kind: "text",
			encoding: "utf16le",
		});
		expect(sniffBufferKind(Buffer.from([0xfe, 0xff, 0x00, 0x48, 0x00, 0x69]))).toEqual({
			kind: "text",
			encoding: "utf16be",
		});
		expect(sniffBufferKind(Buffer.from([0x41, 0x42, 0x00, 0x43]))).toEqual({
			kind: "binary",
			reason: "null-bytes",
		});
		expect(sniffBufferKind(Buffer.from([0x01, 0x02, 0x03, 0x04, 0x41]))).toEqual({
			kind: "binary",
			reason: "control-bytes",
		});
	});

	it("accepts UTF-8 multi-byte characters and high bytes >= 0x80 as text", () => {
		expect(sniffBufferKind(Buffer.from("Olá mundo! café 😀 日本語\n", "utf-8"))).toEqual({
			kind: "text",
			encoding: "utf8",
		});
		// Invalid UTF-8 bytes (0xff 0xfe at offset > 0) must still be treated as text, not binary.
		const withHighBytes = Buffer.concat([Buffer.from("prefix-text-offset-21"), Buffer.from([0xff, 0xfe, 0x80])]);
		expect(sniffBufferKind(withHighBytes)).toEqual({ kind: "text", encoding: "utf8" });
	});

	it("sniffs files from disk via sniffFileKind", async () => {
		const elfPath = join(tempDir, "a.out");
		writeFileSync(elfPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
		expect(await sniffFileKind(elfPath)).toEqual({ kind: "binary", reason: "ELF binary" });
	});
});

describe("formatNumberedLines and read guards", () => {
	const tempDir = mkdtempSync(join(tmpdir(), "nycode-read-guards-"));
	afterAll(() => rmSync(tempDir, { recursive: true, force: true }));
	afterEach(() => vi.unstubAllEnvs());

	it("formats 1-indexed right-aligned lines and keeps empty input empty", () => {
		expect(formatNumberedLines("", 1)).toBe("");
		expect(formatNumberedLines("only", 1)).toBe("1\tonly");
		expect(formatNumberedLines("a\nb\nc", 9)).toBe(" 9\ta\n10\tb\n11\tc");
	});

	it("rejects binary files (ELF, ZIP, SQLite, null bytes) without dumping corrupted UTF-8", async () => {
		const readTool = createReadTool(tempDir);
		const elf = join(tempDir, "bin.elf");
		const zip = join(tempDir, "archive.zip");
		const db = join(tempDir, "data.sqlite");
		const nul = join(tempDir, "raw.bin");
		writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x00]));
		writeFileSync(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
		writeFileSync(db, Buffer.from("SQLite format 3\0rest"));
		writeFileSync(nul, Buffer.from([0x61, 0x62, 0x00, 0x63]));

		await expect(readTool.execute("b1", { path: elf })).rejects.toThrow(/Cannot read binary file.*ELF binary/);
		await expect(readTool.execute("b2", { path: zip })).rejects.toThrow(/Cannot read binary file.*ZIP archive/);
		await expect(readTool.execute("b3", { path: db })).rejects.toThrow(/Cannot read binary file.*SQLite database/);
		await expect(readTool.execute("b4", { path: nul })).rejects.toThrow(/Cannot read binary file.*null-bytes/);
	});

	it("decodes UTF-16 LE BOM files cleanly with numbered content and unnumbered structuredContent", async () => {
		const utf16Path = join(tempDir, "utf16le.txt");
		const text = "First line\nSecond line\nThird line";
		writeFileSync(utf16Path, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));

		const readTool = createReadTool(tempDir);
		const result = await readTool.execute("u16-1", { path: utf16Path });
		expect(result.content[0]).toEqual({
			type: "text",
			text: "1\tFirst line\n2\tSecond line\n3\tThird line\n\n[decoded from UTF-16]",
		});
		expect(result.structuredContent).toBe(text);

		const sliced = await readTool.execute("u16-2", { path: utf16Path, offset: 2, limit: 1 });
		expect(sliced.content[0]).toEqual({
			type: "text",
			text: "2\tSecond line\n\n[1 more lines in file. Use offset=3 to continue.]\n\n[decoded from UTF-16]",
		});
	});

	it("enforces 10 MiB preflight unless offset+limit or allow_large is provided", async () => {
		const bigPath = join(tempDir, "over-10mb.txt");
		const line = `${"a".repeat(1023)}\n`;
		writeFileSync(bigPath, line.repeat(10 * 1024 + 32)); // ~10.03 MiB

		const readTool = createReadTool(tempDir);
		await expect(readTool.execute("big-1", { path: bigPath })).rejects.toThrow(/exceeds 10\.0MB limit/);

		const sliced = await readTool.execute("big-2", { path: bigPath, offset: 5, limit: 2 });
		expect(sliced.content[0]?.type).toBe("text");
		expect((sliced.content[0] as { text: string }).text).toContain("5\t");
		expect((sliced.content[0] as { text: string }).text).toContain("6\t");

		const allowed = await readTool.execute("big-3", { path: bigPath, offset: 1, limit: 1, allow_large: true });
		expect((allowed.content[0] as { text: string }).text).toContain("1\t");
	});

	it("scales truncation cap dynamically when allow_large is true", async () => {
		const medPath = join(tempDir, "medium.txt");
		// ~120 KB total (exceeds default 50 KB cap, fits within allow_large dynamic cap)
		const lines = Array.from({ length: 600 }, (_, i) => `Line ${i + 1}: ${"x".repeat(190)}`);
		writeFileSync(medPath, lines.join("\n"));

		const def = createReadToolDefinition(tempDir);
		const ctx = {
			cwd: tempDir,
			getContextUsage: () => ({ tokens: 10_000, contextWindow: 200_000, percent: 5 }),
		} as unknown as ExtensionToolContext;

		const defaultRes = await def.execute("cap-1", { path: medPath }, undefined, undefined, ctx);
		expect(defaultRes.details?.truncation?.truncated).toBe(true);

		const largeRes = await def.execute("cap-2", { path: medPath, allow_large: true }, undefined, undefined, ctx);
		expect(largeRes.details?.truncation).toBeUndefined();
		expect((largeRes.content[0] as { text: string }).text).toContain("600\tLine 600:");
	});

	it("shell-quotes filenames with spaces and single quotes in oversized-line sed guidance", async () => {
		const subDir = join(tempDir, "dir");
		mkdirSync(subDir, { recursive: true });
		const weirdRel = "dir/my 'file' name.txt";
		writeFileSync(join(tempDir, weirdRel), "x".repeat(60 * 1024));

		const readTool = createReadTool(tempDir);
		const res = await readTool.execute("quote-1", { path: weirdRel });
		expect((res.content[0] as { text: string }).text).toContain("sed -n '1p' 'dir/my '\\''file'\\'' name.txt'");
	});

	it("renders numbered read output in TUI without corrupting syntax highlighting", () => {
		initTheme("dark");
		const component = new ToolExecutionComponent(
			"read",
			"render-numbered",
			{ path: "sample.ts" },
			{},
			createReadToolDefinition(tempDir),
			{ requestRender() {} } as TUI,
			tempDir,
		);
		component.updateResult(
			{
				content: [{ type: "text", text: "1\tconst answer = 42;\n2\texport default answer;" }],
				details: undefined,
				isError: false,
			},
			false,
		);
		component.setExpanded(true);
		const plain = stripVTControlCharacters(component.render(120).join("\n"));
		expect(plain).toContain("1 const answer = 42;");
		expect(plain).toContain("2 export default answer;");
		expect(plain).not.toContain("1\tconst");
	});
});

describe("PDF reading (parsePageRange & pure-TS fallback)", () => {
	const tempDir = mkdtempSync(join(tmpdir(), "nycode-pdf-test-"));
	afterAll(() => rmSync(tempDir, { recursive: true, force: true }));
	afterEach(() => vi.unstubAllEnvs());

	it("validates page ranges and enforces max 20 pages per call", () => {
		expect(parsePageRange("3")).toEqual({ startPage: 3, endPage: 3 });
		expect(parsePageRange("1-5")).toEqual({ startPage: 1, endPage: 5 });
		expect(parsePageRange("1-20")).toEqual({ startPage: 1, endPage: MAX_PDF_PAGES_PER_CALL });
		expect(parsePageRange("2-10", 5)).toEqual({ startPage: 2, endPage: 5 });

		expect(() => parsePageRange("0-3")).toThrow(/1-indexed/);
		expect(() => parsePageRange("5-2")).toThrow(/before start page/);
		expect(() => parsePageRange("1-21")).toThrow(/exceeding the maximum of 20/);
		expect(() => parsePageRange("abc")).toThrow(/Invalid pages range/);
		expect(() => parsePageRange("15", 10)).toThrow(/out of bounds/);
	});

	it("extracts text from uncompressed and FlateDecode PDFs via pure-TS fallback and enforces >10-page guard", async () => {
		vi.stubEnv("NYCODE_PDF_DISABLE_POPPLER", "1");

		const smallPdf = join(tempDir, "small.pdf");
		writeFileSync(
			smallPdf,
			buildSyntheticPdf([
				{ text: "Hello Page One", compress: false },
				{ text: "Compressed Page Two", compress: true },
			]),
		);

		const readTool = createReadTool(tempDir);
		const smallRes = await readTool.execute("pdf-1", { path: smallPdf });
		const smallText = (smallRes.content[0] as { text: string }).text;
		expect(smallText).toContain("Hello Page One");
		expect(smallText).toContain("Compressed Page Two");
		expect(smallRes.structuredContent).toBe(smallText);

		// 12-page PDF requires explicit pages
		const largePdf = join(tempDir, "twelve.pdf");
		writeFileSync(
			largePdf,
			buildSyntheticPdf(
				Array.from({ length: 12 }, (_, i) => ({ text: `Content of page ${i + 1}`, compress: true })),
			),
		);
		await expect(readTool.execute("pdf-2", { path: largePdf })).rejects.toThrow(/12 pages.*Specify a page range/);

		const ranged = await readTool.execute("pdf-3", { path: largePdf, pages: "3-5" });
		const rangedText = (ranged.content[0] as { text: string }).text;
		expect(rangedText).toContain("Content of page 3");
		expect(rangedText).toContain("Content of page 5");
		expect(rangedText).not.toContain("Content of page 2");
		expect(rangedText).not.toContain("Content of page 6");
	});

	it("reports actionable error on scanned/empty PDF without Poppler and blocks decompression bombs", async () => {
		const scannedPdf = join(tempDir, "scanned.pdf");
		writeFileSync(
			scannedPdf,
			buildSyntheticPdf([{ rawStream: Buffer.from([0xff, 0xd8, 0xff]), filter: "DCTDecode" }]),
		);
		await expect(readPdfFile(scannedPdf, "scanned.pdf", { disablePoppler: true })).rejects.toThrow(
			/poppler-utils \(pdftoppm\/pdftotext\)/,
		);

		// Bounded inflate guard: 3 MiB of zeros compresses tiny, exceeds 2 MiB per-stream cap
		const bombPdf = join(tempDir, "bomb.pdf");
		const hugeZeros = deflateSync(Buffer.alloc(3 * 1024 * 1024, 0x20));
		writeFileSync(bombPdf, buildSyntheticPdf([{ rawStream: hugeZeros, filter: "FlateDecode" }]));
		await expect(readPdfFile(bombPdf, "bomb.pdf", { disablePoppler: true })).rejects.toThrow(
			/maximum safe decompressed size|stream limit/i,
		);
	});
});
