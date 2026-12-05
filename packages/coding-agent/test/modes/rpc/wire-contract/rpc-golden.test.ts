// Golden of the RPC wire contract (ADR-0005, ADR-0030): every exported type of rpc-types.ts, with the members of each
// union (named by their `type`, `command`, `kind` or `method` tag) and their field names. Renaming, adding or removing
// a field changes the snapshot and fails this test; update it with `-u` and add a CHANGELOG entry (docs/rpc.md).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(new URL("../../../../src/modes/rpc/rpc-types.ts", import.meta.url));
const TAGS = ["command", "kind", "method", "type"] as const;

/** Source with comments and string-literal contents blanked (lengths kept), so brackets in them never count. */
function blank(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
		.replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length))
		.replace(/"(?:[^"\\\n]|\\.)*"/g, (m) => `"${"_".repeat(m.length - 2)}"`);
}

interface Segment {
	/** Text with strings and comments blanked. */
	text: string;
	/** The same range of the original source. */
	original: string;
}

function isOpen(ch: string): boolean {
	return "{[(<".includes(ch);
}

/** `>` closes a generic unless it is the arrow of a function type. */
function isClose(text: string, i: number): boolean {
	return "}])".includes(text[i]) || (text[i] === ">" && text[i - 1] !== "=");
}

/** Splits at top-level occurrences of `separators` (depth counts `{}`, `[]`, `()` and generic `<>`). */
function splitTop(segment: Segment, separators: string): Segment[] {
	const parts: Segment[] = [];
	let depth = 0;
	let start = 0;
	const push = (end: number) => {
		const raw = segment.text.slice(start, end);
		const lead = raw.length - raw.trimStart().length;
		const text = raw.trim();
		if (text) parts.push({ text, original: segment.original.slice(start + lead, start + lead + text.length) });
	};
	for (let i = 0; i < segment.text.length; i++) {
		const ch = segment.text[i];
		if (isOpen(ch)) depth++;
		else if (isClose(segment.text, i)) depth--;
		else if (depth === 0 && separators.includes(ch)) {
			push(i);
			start = i + 1;
		}
	}
	push(segment.text.length);
	return parts;
}

/** The index of the first `;` outside any brackets at or after `from`. */
function declarationEnd(text: string, from: number): number {
	let depth = 0;
	for (let i = from; i < text.length; i++) {
		if (isOpen(text[i])) depth++;
		else if (isClose(text, i)) depth--;
		else if (depth === 0 && text[i] === ";") return i;
	}
	return text.length;
}

interface Field {
	name: string;
	optional: boolean;
	/** The string literal of a tag field (`type`, `command`, `kind`, `method`). */
	literal?: string;
	/** Fields of the first inline object literal in the field's type (`data: { timedOut: boolean }`), recursively. */
	nested?: Field[];
}

/** The inline object literal that opens first in `type`, as a body segment, or undefined when there is none. */
function inlineObjectBody(type: Segment): Segment | undefined {
	const open = type.text.indexOf("{");
	if (open < 0) return undefined;
	let depth = 0;
	for (let i = open; i < type.text.length; i++) {
		if (type.text[i] === "{") depth++;
		else if (type.text[i] === "}" && --depth === 0) {
			return { text: type.text.slice(open + 1, i), original: type.original.slice(open + 1, i) };
		}
	}
	return undefined;
}

function fieldsOf(body: Segment): Field[] {
	return splitTop(body, ";,").flatMap((member) => {
		const match = /^(?:readonly\s+)?(\w+)(\?)?\s*:/.exec(member.text);
		if (!match) return [];
		const literal = /^[^:]*:\s*"([^"]*)"\s*$/.exec(member.original)?.[1];
		const body = inlineObjectBody({
			text: member.text.slice(match[0].length),
			original: member.original.slice(match[0].length),
		});
		const nested = body ? fieldsOf(body) : [];
		return [
			{
				name: match[1],
				optional: match[2] === "?",
				...(literal === undefined ? {} : { literal }),
				...(nested.length > 0 ? { nested } : {}),
			},
		];
	});
}

const fieldList = (fields: Field[]): string =>
	fields.map((f) => `${f.name}${f.optional ? "?" : ""}${f.nested ? `{${fieldList(f.nested)}}` : ""}`).join(", ");

/** A union member is named by its first tag field with a literal, in this order. */
function describeMember(member: Segment): string {
	if (!member.text.startsWith("{")) return member.original.replace(/\s+/g, " ");
	const close = member.text.lastIndexOf("}");
	const fields = fieldsOf({ text: member.text.slice(1, close), original: member.original.slice(1, close) });
	const tag = TAGS.map((name) => fields.find((field) => field.name === name)?.literal).find((l) => l !== undefined);
	return `${tag ?? "(untagged)"}: ${fieldList(fields)}`;
}

function serializeRpcTypes(source: string): string {
	const text = blank(source);
	const out: string[] = [];
	const declaration = /^export (type|interface) (\w+)(?:<[^>]*>)?\s*(=)?/gm;
	for (let match = declaration.exec(text); match; match = declaration.exec(text)) {
		const [, kind, name, equals] = match;
		const from = declaration.lastIndex;
		if (kind === "interface") {
			const open = text.indexOf("{", from);
			const close = text.indexOf("\n}", open);
			const body = { text: text.slice(open + 1, close), original: source.slice(open + 1, close) };
			out.push(`${name}: ${fieldList(fieldsOf(body))}`);
		} else if (equals) {
			const end = declarationEnd(text, from);
			out.push(`${name}:`);
			for (const member of splitTop({ text: text.slice(from, end), original: source.slice(from, end) }, "|")) {
				out.push(`  | ${describeMember(member)}`);
			}
		}
	}
	return `${out.join("\n")}\n`;
}

describe("RPC wire contract golden", () => {
	it("matches the committed snapshot of rpc-types.ts", async () => {
		await expect(serializeRpcTypes(readFileSync(SOURCE, "utf-8"))).toMatchFileSnapshot(
			"./rpc-golden/rpc-types.snap.txt",
		);
	});

	it("lists the commands and responses by tag", () => {
		const golden = serializeRpcTypes(readFileSync(SOURCE, "utf-8"));
		expect(golden).toContain("| prompt: id?, type, message, images?, streamingBehavior?, verbatim?, promptId?");
		expect(golden).toContain("| wait: id?, type, timeoutMs?");
	});

	it("lists the fields of inline object literal types", () => {
		const golden = serializeRpcTypes(readFileSync(SOURCE, "utf-8"));
		expect(golden).toContain("| wait: id?, type, command, success, data{timedOut}");
		expect(golden).toContain("data{disposition}");
	});

	it("notices a renamed nested field", () => {
		const source = readFileSync(SOURCE, "utf-8");
		for (const [from, to] of [
			["timedOut: boolean", "timedout: boolean"],
			["data: { disposition: PromptDisposition }", "data: { disposal: PromptDisposition }"],
		]) {
			expect(source).toContain(from);
			expect(serializeRpcTypes(source.replace(from, to))).not.toBe(serializeRpcTypes(source));
		}
	});

	it("notices a renamed field", () => {
		const source = readFileSync(SOURCE, "utf-8");
		expect(serializeRpcTypes(source.replace("streamingBehavior?:", "streamBehavior?:"))).not.toBe(
			serializeRpcTypes(source),
		);
	});
});
