// Out-of-band strings for codemode scripts (experimental.codemodeV2): file bodies and other long text travel in the
// tool's `payloads` field and are read in the script as `payloads.<key>`, so they are never JSON-escaped inside the
// JavaScript inside the JSON of `code`. Also the preflight that names a key the script reads but the call lacks, and
// images that nested tools return, which go to the script's result instead of being dropped.
import type { ImageContent, TextContent } from "@nycode/ai";

export type PayloadPreflight = { kind: "ok" } | { kind: "missing_payload_key"; key: string; line: number };

/** The declaration put in front of the script: a frozen object, on the script's first line so line numbers hold. */
export function payloadPrelude(payloads: Readonly<Record<string, string>>): string {
	const serialized = JSON.stringify(payloads)
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
	return `const payloads = Object.freeze(${serialized}); `;
}

// `payloads.key` or `payloads?.key`, not `x.payloads.key`. Bracket reads (`payloads[name]`) are not checked: their key
// is often computed, and a literal one sits in a string the caller has blanked.
const PAYLOAD_READ = /(?<![\w$.])payloads\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g;

/** The first dotted payload key the script reads that `payloads` lacks; `source` must have its literals blanked. */
export function preflightPayloads(source: string, payloads: Readonly<Record<string, string>>): PayloadPreflight {
	for (const match of source.matchAll(PAYLOAD_READ)) {
		const key = match[1] ?? "";
		if (Object.hasOwn(payloads, key)) continue;
		return { kind: "missing_payload_key", key, line: source.slice(0, match.index).split("\n").length };
	}
	return { kind: "ok" };
}

/** A nested tool's content for the script: its text, with images moved to `hoisted` and named by a marker line. */
export function hoistNestedImages(
	toolName: string,
	content: readonly (TextContent | ImageContent)[],
	hoisted: ImageContent[],
): string {
	const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
	const images = content.filter((block): block is ImageContent => block.type === "image");
	if (images.length === 0) return text;
	hoisted.push(...images);
	const note = `[${images.length} image(s) from ${toolName} attached to the script result]`;
	return text ? `${text}\n${note}` : note;
}
