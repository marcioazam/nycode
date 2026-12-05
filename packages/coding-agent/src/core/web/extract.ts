// What web_fetch hands the model under experimental.webV2: the page's main content (article/main, without navigation,
// sidebars, forms and heavy data: URIs), PDFs as their text, anything else binary named instead of decoded, and page
// text for a helper model with the untrusted fence defused. Converts with the existing linear HTML converter.
import { htmlToMarkdown } from "../../extensions/_shared/web/html-markdown.ts";
import { pdfText } from "./pdf.ts";

export type ExtractedDocument =
	| {
			readonly kind: "markdown";
			readonly text: string;
			readonly source: "native-md" | "main-content" | "linear-fallback";
	  }
	| { readonly kind: "pdf-text"; readonly pages: number; readonly text: string }
	| { readonly kind: "plain-text"; readonly text: string }
	| { readonly kind: "binary"; readonly text: string };

/** The Accept header that lets a site answer with markdown directly. */
export const ACCEPT_MARKDOWN = "text/markdown, text/html;q=0.9, text/plain;q=0.8, application/pdf;q=0.7, */*;q=0.5";

// Past this the main-content pass is skipped: the linear converter alone bounds the work on pathological pages.
const MAX_MAIN_CONTENT_CHARS = 2_000_000;
// A main/article block shorter than this is a stub (a cookie banner's <main>), not the content.
const MIN_MAIN_CHARS = 400;

/** The document for a fetched body; `raw` is latin1-decoded bytes for a PDF, decoded text otherwise. */
export function extractDocument(raw: string, contentType: string): ExtractedDocument {
	const type = contentType.toLowerCase();
	if (type.includes("application/pdf")) return pdfDocument(raw);
	if (type.includes("text/markdown")) return { kind: "markdown", text: stripDataUris(raw), source: "native-md" };
	if (type.includes("html")) return htmlDocument(raw);
	if (type === "" || type.startsWith("text/") || /json|xml|javascript|yaml|csv/.test(type))
		return { kind: "plain-text", text: raw };
	return {
		kind: "binary",
		text: `(binary content, ${type.split(";")[0] ?? type}, ${raw.length} bytes: not shown; fetch a text or PDF URL instead)`,
	};
}

/** Whether the body must be read as bytes (latin1) rather than decoded as text. */
export function isBinaryBody(contentType: string): boolean {
	return /application\/pdf/i.test(contentType);
}

function pdfDocument(raw: string): ExtractedDocument {
	const { pages, text } = pdfText(Buffer.from(raw, "latin1"));
	return {
		kind: "pdf-text",
		pages,
		text: text.trim()
			? text
			: `(PDF with ${pages} page(s): no text could be extracted locally — scanned images or fonts with custom encodings)`,
	};
}

function htmlDocument(html: string): ExtractedDocument {
	if (html.length > MAX_MAIN_CONTENT_CHARS)
		return { kind: "markdown", text: stripDataUris(htmlToMarkdown(html)), source: "linear-fallback" };
	const main = mainContent(html);
	const text = stripDataUris(htmlToMarkdown(main ?? withoutChrome(html)));
	return { kind: "markdown", text, source: main ? "main-content" : "linear-fallback" };
}

const CHROME_BLOCKS = /<(nav|aside|header|footer|form|noscript|svg|dialog)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** The page without navigation, sidebars, headers, footers, forms and inline SVG. */
function withoutChrome(html: string): string {
	return html.replace(CHROME_BLOCKS, "");
}

/** The longest <article> or <main> block when it carries real content, else undefined. */
function mainContent(html: string): string | undefined {
	let best: string | undefined;
	for (const match of html.matchAll(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
		const inner = withoutChrome(match[2] ?? "");
		if (!best || inner.length > best.length) best = inner;
	}
	return best && htmlToMarkdown(best).trim().length >= MIN_MAIN_CHARS ? best : undefined;
}

/** Markdown images and links whose target is a data: URI become a short placeholder. */
export function stripDataUris(text: string): string {
	return text
		.replace(/!\[([^\]]*)\]\(data:[^)]*\)/g, (_m, alt: string) => (alt ? `[image: ${alt}]` : "[image]"))
		.replace(/\bdata:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{200,}/gi, "[data URI removed]");
}

/** Page text for the `<untrusted_page_content>` fence: a tag of that name inside the page is defused, so the page
 * cannot close the fence and speak as the prompt. */
export function escapeUntrustedFence(text: string): string {
	return text.replace(/<(\/?untrusted_page_content\b)/gi, "&lt;$1");
}
