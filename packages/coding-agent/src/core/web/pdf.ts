// Local, dependency-free PDF text extraction for web_fetch (experimental.webV2): inflate the content streams and read
// the text-showing operators (Tj, TJ, ', "), literal and hex strings alike. Strings of CID fonts (the usual output of
// LaTeX, Word and browsers) are decoded through the document's ToUnicode CMaps; scans and fonts without a ToUnicode
// map yield no text, which the caller reports instead of showing decoded binary.
// shortcut: the ToUnicode maps of all fonts are merged into one (first mapping wins), not resolved per font resource;
// a document whose fonts reuse codes for different glyphs can mix characters. Resolve per font if that shows up.
import { inflateSync } from "node:zlib";

// Bounds a decompression bomb: the inflated streams of one PDF never exceed this in total.
const MAX_INFLATED_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_CHARS = 2_000_000;

/** Code (as a hex string of `bytes` bytes) to Unicode text, from the document's ToUnicode CMaps. */
interface ToUnicode {
	bytes: number;
	map: Map<string, string>;
}

/** The page count and the text of a PDF's content streams. */
export function pdfText(bytes: Buffer): { pages: number; text: string } {
	const raw = bytes.toString("latin1");
	const pages = (raw.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
	const streams = inflatedStreams(raw, bytes);
	const cmap = toUnicodeOf(streams.filter((s) => s.includes("begincmap")));
	const parts: string[] = [];
	let size = 0;
	for (const content of streams) {
		if (content.includes("begincmap")) continue;
		const text = showText(content, cmap);
		if (!text) continue;
		parts.push(text);
		size += text.length;
		if (size > MAX_TEXT_CHARS) break;
	}
	return {
		pages,
		text: parts
			.join("\n")
			.replace(/[ \t]+\n/g, "\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
	};
}

/** The decoded bodies of the document's streams, images and embedded font programs left out. */
function inflatedStreams(raw: string, bytes: Buffer): string[] {
	let budget = MAX_INFLATED_BYTES;
	const out: string[] = [];
	for (const match of raw.matchAll(/<<((?:(?!>>)[\s\S]){0,2000}?)>>\s*stream\r?\n/g)) {
		const start = (match.index ?? 0) + match[0].length;
		const end = raw.indexOf("endstream", start);
		if (end === -1 || budget <= 0) break;
		const dict = match[1] ?? "";
		if (/\/Subtype\s*\/Image|\/Type\s*\/XObject|\/Length1|\/FontFile/.test(dict)) continue;
		try {
			const body = bytes.subarray(start, end);
			const content = /\/FlateDecode/.test(dict)
				? inflateSync(body, { maxOutputLength: budget }).toString("latin1")
				: /\/Filter/.test(dict)
					? ""
					: body.subarray(0, budget).toString("latin1");
			budget -= content.length;
			if (content) out.push(content);
		} catch {
			// a stream that does not inflate (truncated, other filter) carries no text we can read
		}
	}
	return out;
}

/** The merged ToUnicode map of the CMap streams (bfchar and bfrange; the code width from the codespace range). */
function toUnicodeOf(cmaps: readonly string[]): ToUnicode {
	const map = new Map<string, string>();
	let bytes = 1;
	const set = (code: string, text: string) => {
		const key = code.toUpperCase();
		if (!map.has(key)) map.set(key, text);
	};
	for (const cmap of cmaps) {
		const space = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(cmap)?.[1];
		if (space) bytes = Math.max(bytes, Math.floor(space.length / 2));
		for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
			for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g))
				set(pair[1] ?? "", utf16(pair[2] ?? ""));
		}
		for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
			for (const range of (block[1] ?? "").matchAll(
				/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]*)>|\[([^\]]*)\])/g,
			)) {
				const lo = Number.parseInt(range[1] ?? "0", 16);
				const hi = Number.parseInt(range[2] ?? "0", 16);
				const width = (range[1] ?? "").length;
				const list = range[4] ? [...range[4].matchAll(/<([0-9A-Fa-f]*)>/g)].map((m) => m[1] ?? "") : undefined;
				// A range never spans more than one byte's worth of codes (the CMap spec); larger is malformed input.
				for (let code = lo; code <= hi && code - lo < 256; code++) {
					const key = code.toString(16).padStart(width, "0");
					if (list) set(key, utf16(list[code - lo] ?? ""));
					else set(key, shifted(range[3] ?? "", code - lo));
				}
			}
		}
	}
	return { bytes, map };
}

/** UTF-16BE hex to text. */
function utf16(hex: string): string {
	let out = "";
	for (let i = 0; i + 4 <= hex.length; i += 4) {
		out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16));
	}
	return out;
}

/** The destination of a bfrange entry `offset` codes past its start: the last UTF-16 unit is incremented. */
function shifted(hex: string, offset: number): string {
	const text = utf16(hex);
	if (!text) return "";
	return text.slice(0, -1) + String.fromCharCode(text.charCodeAt(text.length - 1) + offset);
}

/** The strings a content stream shows, a line per text line (Td/TD/T*, quote operators) or text block (ET). */
function showText(content: string, cmap: ToUnicode): string {
	let out = "";
	const tokens = content.matchAll(
		/\((?:\\[\s\S]|[^\\)])*\)|(?<!<)<[0-9A-Fa-f\s]*>(?!>)|\[[^\]]*\]\s*TJ|T\*|Td|TD|ET|'|"/g,
	);
	for (const [token] of tokens) {
		if (token.startsWith("(")) out += decodeLiteral(unescapePdfString(token.slice(1, -1)), cmap);
		else if (token.startsWith("<")) out += decodeHex(token.slice(1, -1), cmap);
		else if (token.startsWith("[")) {
			for (const piece of token.matchAll(/\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|-?\d+(?:\.\d+)?/g)) {
				const value = piece[0];
				if (value.startsWith("(")) out += decodeLiteral(unescapePdfString(value.slice(1, -1)), cmap);
				else if (value.startsWith("<")) out += decodeHex(value.slice(1, -1), cmap);
				// A large negative kern inside TJ is a word gap.
				else if (Number(value) < -200) out += " ";
			}
		} else out += "\n";
	}
	return out.replace(/[^\S\n]+/g, " ").trim();
}

/** A hex string through the ToUnicode map, code by code; without a map, its bytes as Latin-1. */
function decodeHex(hex: string, cmap: ToUnicode): string {
	const clean = hex.replace(/\s+/g, "");
	if (cmap.map.size === 0) return Buffer.from(clean, "hex").toString("latin1");
	const width = cmap.bytes * 2;
	let out = "";
	for (let i = 0; i + width <= clean.length; i += width)
		out += cmap.map.get(clean.slice(i, i + width).toUpperCase()) ?? "";
	return out;
}

/** A literal string: as Latin-1, unless it is a run of CID codes the ToUnicode map knows every one of. */
function decodeLiteral(text: string, cmap: ToUnicode): string {
	if (cmap.map.size === 0 || text.length % cmap.bytes !== 0) return text;
	const hex = Buffer.from(text, "latin1").toString("hex");
	const width = cmap.bytes * 2;
	for (let i = 0; i < hex.length; i += width) if (!cmap.map.has(hex.slice(i, i + width).toUpperCase())) return text;
	return decodeHex(hex, cmap);
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "", f: "", "(": "(", ")": ")", "\\": "\\" };

function unescapePdfString(text: string): string {
	return text.replace(/\\([0-7]{1,3}|[\s\S])/g, (_m, code: string) =>
		/^[0-7]/.test(code)
			? String.fromCharCode(Number.parseInt(code, 8))
			: (ESCAPES[code] ?? (code === "\n" ? "" : code)),
	);
}
