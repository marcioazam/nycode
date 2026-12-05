/** Escaping for text placed inside an XML attribute of a model-facing envelope tag. */

const XML_ATTR_ESCAPES: Record<string, string> = { "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" };

/** `value` with `& " < >` escaped, so it can neither close the attribute nor open or close a tag. */
export function escapeXmlAttr(value: string): string {
	return value.replace(/[&"<>]/g, (ch) => XML_ATTR_ESCAPES[ch] ?? ch);
}
