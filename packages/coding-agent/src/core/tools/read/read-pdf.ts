/**
 * Zero-dependency PDF reader for the read tool.
 * Uses poppler-utils (`pdfinfo`, `pdftotext`, `pdftoppm`) when available (`shell: false`, 10s timeout),
 * with a bounded pure-TS `node:zlib` + PDF text operator fallback when Poppler is absent.
 */

import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import type { ImageContent, ModelImageResizeOptions, TextContent } from "@nycode/ai";
import { processImage } from "../../../image/image-process.ts";

export const MAX_PDF_PAGES_PER_CALL = 20;
export const MAX_PDF_PAGES_WITHOUT_RANGE = 10;

const PDF_CMD_TIMEOUT_MS = 10_000;
const MAX_PURE_TS_PDF_BYTES = 50 * 1024 * 1024;
const MAX_STREAM_INFLATE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_INFLATE_BYTES = 8 * 1024 * 1024;

export interface ReadPdfOptions {
	pages?: string;
	signal?: AbortSignal;
	autoResizeImages?: boolean;
	resizeOptions?: ModelImageResizeOptions;
	modelSupportsImages?: boolean;
	disablePoppler?: boolean;
}

export interface ReadPdfResult {
	content: (TextContent | ImageContent)[];
	structuredText: string;
	totalPages?: number;
	startPage: number;
	endPage: number;
}

type SpawnResult = { ok: true; stdout: Buffer } | { ok: false; notFound: boolean; message: string };
interface PdfObj {
	dict: string;
	stream: Buffer | undefined;
}

interface PureTsPages {
	pageTexts: string[];
	totalPages: number | undefined;
}

/** A capture group the pattern cannot skip; a missing one means the pattern changed, so fail loudly. */
function group(match: RegExpExecArray, index: number): string {
	const value = match[index];
	if (value === undefined) throw new Error(`PDF pattern group ${index} did not match.`);
	return value;
}

const popplerAvailable = new Map<string, boolean>();
const PDF_ESC: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };

export function parsePageRange(spec: string, totalPages?: number): { startPage: number; endPage: number } {
	const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(spec.trim());
	if (!m) throw new Error(`Invalid pages range "${spec}". Use a single page (e.g. "3") or range (e.g. "1-5").`);
	const startPage = Number.parseInt(group(m, 1), 10);
	const rawEnd = m[2] !== undefined ? Number.parseInt(m[2], 10) : startPage;
	if (!Number.isSafeInteger(startPage) || !Number.isSafeInteger(rawEnd) || startPage < 1 || rawEnd < 1) {
		throw new Error(`Invalid pages range "${spec}": page numbers must be 1-indexed positive integers.`);
	}
	if (rawEnd < startPage) {
		throw new Error(`Invalid pages range "${spec}": end page (${rawEnd}) is before start page (${startPage}).`);
	}
	if (rawEnd - startPage + 1 > MAX_PDF_PAGES_PER_CALL) {
		throw new Error(
			`Page range "${spec}" requests ${rawEnd - startPage + 1} pages, exceeding the maximum of ${MAX_PDF_PAGES_PER_CALL} pages per call.`,
		);
	}
	if (totalPages !== undefined && totalPages > 0) {
		if (startPage > totalPages)
			throw new Error(`Page range "${spec}" is out of bounds for this ${totalPages}-page PDF.`);
		return { startPage, endPage: Math.min(rawEnd, totalPages) };
	}
	return { startPage, endPage: rawEnd };
}

function runPoppler(cmd: string, args: string[], signal?: AbortSignal): Promise<SpawnResult> {
	if (popplerAvailable.get(cmd) === false) return Promise.resolve({ ok: false, notFound: true, message: "missing" });
	if (signal?.aborted) return Promise.reject(new Error("Operation aborted"));
	return new Promise<SpawnResult>((resolve, reject) => {
		const child = spawn(cmd, args, { shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		const chunks: Buffer[] = [];
		let stderr = "";
		let settled = false;
		const done = (outcome: SpawnResult | Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			if (outcome instanceof Error) reject(outcome);
			else resolve(outcome);
		};
		const onAbort = () => {
			child.kill("SIGKILL");
			done(new Error("Operation aborted"));
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			done({ ok: false, notFound: false, message: `${cmd} timed out` });
		}, PDF_CMD_TIMEOUT_MS);
		signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout?.on("data", (c: Buffer) => chunks.push(c));
		child.stderr?.on("data", (c: Buffer) => {
			stderr += c.toString("utf-8");
		});
		child.once("error", (err: NodeJS.ErrnoException) => {
			if (err.code === "ENOENT") popplerAvailable.set(cmd, false);
			done({ ok: false, notFound: err.code === "ENOENT", message: err.message });
		});
		child.once("close", (code) => {
			if (code === 0) {
				popplerAvailable.set(cmd, true);
				done({ ok: true, stdout: Buffer.concat(chunks) });
			} else done({ ok: false, notFound: false, message: stderr.trim() || `${cmd} exited ${code}` });
		});
	});
}

function decodePdfString(tok: string): string {
	if (tok[0] === "<") {
		const hex = tok.slice(1, -1).replace(/\s+/g, "");
		const bytes = Buffer.from(hex.length % 2 === 1 ? `${hex}0` : hex, "hex");
		if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
			const copy = Buffer.from(bytes.subarray(2));
			copy.swap16();
			return copy.toString("utf16le");
		}
		return bytes.toString("latin1");
	}
	return tok.slice(1, -1).replace(/\\(\r\n|\r|\n|[0-7]{1,3}|.)/g, (_m, s: string) => {
		if (s === "\r\n" || s === "\r" || s === "\n") return "";
		const escaped = PDF_ESC[s];
		if (escaped !== undefined) return escaped;
		return /^[0-7]{1,3}$/.test(s) ? String.fromCharCode(Number.parseInt(s, 8) & 0xff) : s;
	});
}

function extractStreamText(src: string): string {
	const out: string[] = [];
	let pending: string | undefined;
	const re =
		// Inside `[...]` a parenthesis only opens a string: letting `[^[\]]` also take `(` made the two branches
		// ambiguous and the scan exponential (CodeQL js/redos).
		/\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]*>|\[(?:[^[\]()]|\((?:\\.|[^\\()])*\))*\]|\b(?:Tj|TJ|T\*|Td|TD|ET)\b|['"]/g;
	for (const [t] of src.matchAll(re)) {
		if (t[0] === "(" || t[0] === "<") pending = decodePdfString(t);
		else if (t[0] === "[") {
			pending = [...t.slice(1, -1).matchAll(/\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]*>|-?\d+(?:\.\d+)?/g)]
				.map(([v]) => (v[0] === "(" || v[0] === "<" ? decodePdfString(v) : Number.parseFloat(v) <= -120 ? " " : ""))
				.join("");
		} else if ((t === "Tj" || t === "TJ" || t === "'" || t === '"') && pending !== undefined) {
			out.push(t === "'" || t === '"' ? `\n${pending}` : pending);
			pending = undefined;
		} else if (t === "T*" || t === "Td" || t === "TD" || t === "ET") {
			if (out.length > 0 && out[out.length - 1] !== "\n") out.push("\n");
			pending = undefined;
		}
	}
	return out
		.join("")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function decodePdfStream(obj: PdfObj, budget: { remaining: number }): string {
	if (!obj.stream?.length) return "";
	const maxOut = Math.min(MAX_STREAM_INFLATE_BYTES, budget.remaining);
	if (maxOut <= 0) throw new Error("PDF decompressed stream limit exceeded.");
	if (!/\/FlateDecode\b/.test(obj.dict)) {
		if (/\/Filter\b/.test(obj.dict)) return "";
		budget.remaining -= obj.stream.length;
		return obj.stream.toString("latin1");
	}
	let inflated: Buffer;
	try {
		inflated = inflateSync(obj.stream, { maxOutputLength: maxOut });
	} catch (err: unknown) {
		const code = err instanceof Error && "code" in err ? (err as NodeJS.ErrnoException).code : undefined;
		if (err instanceof RangeError || code === "ERR_BUFFER_TOO_LARGE") {
			throw new Error("PDF stream exceeded maximum safe decompressed size.");
		}
		try {
			inflated = inflateRawSync(obj.stream, { maxOutputLength: maxOut });
		} catch {
			return "";
		}
	}
	budget.remaining -= inflated.length;
	return inflated.toString("latin1");
}

function extractPureTsPages(buf: Buffer): PureTsPages {
	const latin1 = buf.toString("latin1");
	const objects = new Map<number, PdfObj>();
	const pageIds: number[] = [];
	const objRe = /(\d+)\s+\d+\s+obj\b/g;

	for (let m = objRe.exec(latin1); m !== null; m = objRe.exec(latin1)) {
		const bodyStart = m.index + m[0].length;
		const endObjIdx = latin1.indexOf("endobj", bodyStart);
		if (endObjIdx === -1) break;
		const body = latin1.slice(bodyStart, endObjIdx);
		const sIdx = body.indexOf("stream");
		const dict = sIdx === -1 ? body : body.slice(0, sIdx);
		let stream: Buffer | undefined;
		if (sIdx !== -1) {
			let start = bodyStart + sIdx + 6;
			start +=
				buf[start] === 0x0d && buf[start + 1] === 0x0a ? 2 : buf[start] === 0x0a || buf[start] === 0x0d ? 1 : 0;
			const endLocal = body.lastIndexOf("endstream");
			if (endLocal > sIdx) {
				let end = bodyStart + endLocal;
				while (end > start && (buf[end - 1] === 0x0a || buf[end - 1] === 0x0d)) end--;
				stream = buf.subarray(start, end);
			}
		}
		const num = Number.parseInt(group(m, 1), 10);
		objects.set(num, { dict, stream });
		if (/\/Type\s*\/Page\b(?!s)/.test(dict)) pageIds.push(num);
		objRe.lastIndex = endObjIdx + 6;
	}

	const countMatch = pageIds.length === 0 ? /\/Type\s*\/Pages\b[\s\S]*?\/Count\s+(\d+)/.exec(latin1) : null;
	const totalPages =
		pageIds.length > 0 ? pageIds.length : countMatch ? Number.parseInt(group(countMatch, 1), 10) : undefined;
	const budget = { remaining: MAX_TOTAL_INFLATE_BYTES };
	const readObj = (o: PdfObj | undefined) => (o?.stream ? extractStreamText(decodePdfStream(o, budget)) : "");

	if (pageIds.length === 0) {
		const pageTexts = [...objects.values()].map(readObj).filter(Boolean);
		return { pageTexts, totalPages: totalPages ?? (pageTexts.length || undefined) };
	}

	const pageTexts = pageIds.map((pid) => {
		const dict = objects.get(pid)?.dict ?? "";
		const arr = /\/Contents\s*\[([^\]]*)\]/.exec(dict);
		const one = arr ? null : /\/Contents\s+(\d+)\s+\d+\s+R/.exec(dict);
		const refs = arr
			? [...group(arr, 1).matchAll(/(\d+)\s+\d+\s+R/g)].map((r) => Number.parseInt(group(r, 1), 10))
			: one
				? [Number.parseInt(group(one, 1), 10)]
				: [];
		return refs
			.map((id) => readObj(objects.get(id)))
			.filter(Boolean)
			.join("\n");
	});
	return { pageTexts, totalPages };
}

async function renderPopplerImages(
	absolutePath: string,
	startPage: number,
	endPage: number,
	options: ReadPdfOptions,
): Promise<{ used: boolean; images: ImageContent[] }> {
	const dir = await mkdtemp(join(tmpdir(), "nycode-pdf-"));
	try {
		const args = ["-png", "-r", "150", "-f", String(startPage), "-l", String(endPage), absolutePath, join(dir, "p")];
		const res = await runPoppler("pdftoppm", args, options.signal);
		if (!res.ok) return { used: false, images: [] };
		const images: ImageContent[] = [];
		for (const file of (await readdir(dir)).filter((f) => f.endsWith(".png")).sort()) {
			if (options.signal?.aborted) throw new Error("Operation aborted");
			const processed = await processImage(await readFile(join(dir, file)), "image/png", {
				autoResizeImages: options.autoResizeImages ?? true,
				...(options.resizeOptions === undefined ? {} : { resizeOptions: options.resizeOptions }),
			});
			if (processed.ok) images.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
		}
		return { used: true, images };
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

export async function readPdfFile(
	absolutePath: string,
	displayPath: string,
	options: ReadPdfOptions = {},
): Promise<ReadPdfResult> {
	const usePoppler = !options.disablePoppler && process.env.NYCODE_PDF_DISABLE_POPPLER !== "1";
	let totalPages: number | undefined;
	if (usePoppler) {
		const info = await runPoppler("pdfinfo", [absolutePath], options.signal);
		const m = info.ok ? /^Pages:\s*(\d+)/m.exec(info.stdout.toString("utf-8")) : null;
		if (m) totalPages = Number.parseInt(group(m, 1), 10);
	}

	let pureTs: PureTsPages | undefined;
	const loadPureTs = async () => {
		if (pureTs) return pureTs;
		const st = await stat(absolutePath);
		if (st.size > MAX_PURE_TS_PDF_BYTES) {
			throw new Error(`PDF "${displayPath}" is too large to parse without poppler-utils.`);
		}
		pureTs = extractPureTsPages(await readFile(absolutePath));
		return pureTs;
	};
	if (totalPages === undefined) totalPages = (await loadPureTs()).totalPages;

	let startPage = 1;
	let endPage = totalPages ?? MAX_PDF_PAGES_WITHOUT_RANGE;
	if (options.pages) {
		({ startPage, endPage } = parsePageRange(options.pages, totalPages));
	} else if (totalPages !== undefined && totalPages > MAX_PDF_PAGES_WITHOUT_RANGE) {
		throw new Error(
			`PDF "${displayPath}" has ${totalPages} pages (exceeds ${MAX_PDF_PAGES_WITHOUT_RANGE}-page automatic limit). Specify a page range using pages (e.g. pages="1-5"; max ${MAX_PDF_PAGES_PER_CALL} pages per call).`,
		);
	}

	const rangeLabel =
		totalPages !== undefined ? `pages ${startPage}-${endPage} of ${totalPages}` : `pages ${startPage}-${endPage}`;
	const header = `[PDF: ${displayPath} (${rangeLabel})]`;
	let images: ImageContent[] = [];
	let extractedText = "";
	let popplerUsed = false;

	if (usePoppler) {
		const rangeArgs = ["-f", String(startPage), "-l", String(endPage), absolutePath];
		const txt = await runPoppler("pdftotext", [...rangeArgs, "-"], options.signal);
		if (txt.ok) {
			popplerUsed = true;
			extractedText = txt.stdout.toString("utf-8").trim();
		}
		if (options.modelSupportsImages !== false) {
			const rendered = await renderPopplerImages(absolutePath, startPage, endPage, options);
			if (rendered.used) {
				popplerUsed = true;
				images = rendered.images;
			}
		}
	}

	if (!popplerUsed) {
		const { pageTexts } = await loadPureTs();
		extractedText = pageTexts
			.slice(startPage - 1, endPage)
			.map((t, idx) => (t.trim() ? `--- Page ${startPage + idx} ---\n${t.trim()}` : ""))
			.filter(Boolean)
			.join("\n\n");
	}
	if (!extractedText && images.length === 0) {
		throw new Error(
			`Cannot extract readable text from PDF "${displayPath}" (${rangeLabel}): no extractable text streams found (likely scanned images) and poppler-utils (pdftoppm/pdftotext) is not installed. Install poppler-utils to render PDF pages.`,
		);
	}
	const combinedText = extractedText ? `${header}\n\n${extractedText}` : header;
	return {
		content: [{ type: "text", text: combinedText }, ...images],
		structuredText: combinedText,
		...(totalPages === undefined ? {} : { totalPages }),
		startPage,
		endPage,
	};
}
