import { parse } from "yaml";
import { stripBom } from "./bom.ts";

type ParsedFrontmatter<T extends Record<string, unknown>> = {
	frontmatter: T;
	body: string;
};

const normalizeNewlines = (value: string): string => value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

// A delimiter is a whole `---` line (trailing blanks allowed): `---- rule` or `--- text` open nothing.
const OPENING_DELIMITER = /^---[ \t]*\n/;
const CLOSING_DELIMITER = /\n---[ \t]*(?=\n|$)/;

const extractFrontmatter = (content: string): { yamlString: string | null; body: string } => {
	const normalized = normalizeNewlines(stripBom(content));

	const opening = OPENING_DELIMITER.exec(normalized);
	if (!opening) {
		return { yamlString: null, body: normalized };
	}

	// Search from the opener's newline, so `---\n---` is an empty header.
	const headerStart = opening[0].length;
	const closing = CLOSING_DELIMITER.exec(normalized.slice(headerStart - 1));
	if (!closing) {
		return { yamlString: null, body: normalized };
	}
	const endIndex = headerStart - 1 + closing.index;

	return {
		// A slice keeps the whole file alive (JSC and V8 substrings point into their source), and so would every
		// parsed value: copying the header lets callers keep `name`/`description` without the body (170 skills: ~4 MB).
		yamlString: Buffer.from(normalized.slice(headerStart, Math.max(headerStart, endIndex))).toString(),
		body: normalized.slice(endIndex + closing[0].length).trim(),
	};
};

export const parseFrontmatter = <T extends Record<string, unknown> = Record<string, unknown>>(
	content: string,
): ParsedFrontmatter<T> => {
	const { yamlString, body } = extractFrontmatter(content);
	if (!yamlString) {
		return { frontmatter: {} as T, body };
	}
	const parsed = parse(yamlString);
	return { frontmatter: (parsed ?? {}) as T, body };
};

export const stripFrontmatter = (content: string): string => parseFrontmatter(content).body;
